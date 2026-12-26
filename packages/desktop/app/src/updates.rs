//! Updates from the release feeds, for a copy installed or packed by Velopack.

use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::Duration;

use aiostreams_desktop_core::bridge::{Outbound, UpdateChannel};
use aiostreams_desktop_core::tv_upscaling::Store;
use velopack::locator::{LocationContext, auto_locate_app_manifest};
use velopack::sources::HttpSource;
use velopack::{UpdateCheck, UpdateInfo, UpdateManager, UpdateOptions};

use crate::tv_upscaling;

// Fork: updates come from this fork's own releases, which ship the custom libmpv. The official
// app's are only for switching to it.
const RELEASES: &str = "https://github.com/AbinanJeya/AIOStreams/releases/download";
const OFFICIAL: &str = "https://github.com/Viren070/AIOStreams/releases/download";
const RECHECK: Duration = Duration::from_secs(6 * 60 * 60);
/// Velopack's names for the operating systems, which begin its channel names.
const OS: &str = if cfg!(windows) {
    "win"
} else if cfg!(target_os = "macos") {
    "osx"
} else {
    "linux"
};
const ARCH: &str = if cfg!(target_arch = "aarch64") {
    "arm64"
} else {
    "x64"
};

/// Each channel's feed lives on one release that every build of it replaces.
fn feed(channel: UpdateChannel) -> String {
    if let Ok(url) = std::env::var("AIOSTREAMS_UPDATE_FEED") {
        return url;
    }
    match channel {
        UpdateChannel::Stable => format!("{OFFICIAL}/desktop/"),
        UpdateChannel::Nightly => format!("{OFFICIAL}/desktop-nightly/"),
        UpdateChannel::Fork => format!("{RELEASES}/desktop-nightly/"),
    }
}

fn velopack_channel(channel: UpdateChannel) -> String {
    match channel {
        UpdateChannel::Stable => format!("{OS}-{ARCH}"),
        // The fork's builds are packed as nightlies, on a feed of their own.
        UpdateChannel::Nightly | UpdateChannel::Fork => format!("{OS}-{ARCH}-nightly"),
    }
}

/// Fork: there while updates wait to be asked for. A file, as the page's settings can't be read yet
/// when the app starts, which is when an update installs.
const ASK_FIRST: &str = "ask-before-updating";

pub fn automatic(data_dir: &Path) -> bool {
    !data_dir.join(ASK_FIRST).exists()
}

pub fn set_automatic(data_dir: &Path, on: bool) {
    if on == automatic(data_dir) {
        return;
    }
    let file = data_dir.join(ASK_FIRST);
    let done = if on {
        std::fs::remove_file(file)
    } else {
        std::fs::write(file, "")
    };
    if let Err(e) = done {
        log::warn!("installing updates by itself on={on}: {e}");
    }
}

pub enum Command {
    Check,
    /// Downloads the official app of that channel and restarts into it.
    Switch(UpdateChannel),
    Apply,
}

pub struct Updater {
    commands: Sender<Command>,
}

impl Updater {
    /// Nothing to update in a build Velopack did not pack, such as `cargo run`.
    pub fn start(tvs: Store, emit: impl Fn(Outbound) + Send + 'static) -> Option<Updater> {
        if let Err(e) = auto_locate_app_manifest(LocationContext::FromCurrentExe) {
            log::info!("updates off: {e}");
            return None;
        }
        let (commands, received) = mpsc::channel();
        std::thread::Builder::new()
            .name("updates".into())
            .spawn(move || {
                let mut state = State {
                    channel: UpdateChannel::Fork,
                    ready: None,
                    emit,
                };
                loop {
                    match received.recv_timeout(RECHECK) {
                        Ok(Command::Check) => state.check(),
                        Ok(Command::Switch(channel)) => state.switch(channel, &tvs),
                        Ok(Command::Apply) => state.apply(),
                        Err(RecvTimeoutError::Timeout) => state.check(),
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
            })
            .ok()?;
        Some(Updater { commands })
    }

    pub fn send(&self, command: Command) {
        let _ = self.commands.send(command);
    }
}

struct State<E> {
    /// The fork's own but while switching to the official app.
    channel: UpdateChannel,
    /// Downloaded and waiting for a restart.
    ready: Option<(UpdateManager, UpdateInfo)>,
    emit: E,
}

impl<E: Fn(Outbound)> State<E> {
    fn report(&self, state: &'static str, version: Option<String>, error: Option<String>) {
        (self.emit)(Outbound::UpdateState {
            state,
            channel: Some(self.channel),
            version,
            error,
        });
    }

    fn manager(&self) -> Result<UpdateManager, velopack::Error> {
        let options = UpdateOptions {
            ExplicitChannel: Some(velopack_channel(self.channel)),
            // The official app may be a version behind.
            AllowVersionDowngrade: self.channel != UpdateChannel::Fork,
            ..Default::default()
        };
        UpdateManager::new(HttpSource::new(feed(self.channel)), Some(options), None)
    }

    /// Restarting is part of what was asked for. Left waiting, the next start would install an
    /// official build only where it is the newer one.
    fn switch(&mut self, channel: UpdateChannel, tvs: &Store) {
        log::info!("switching to channel={channel:?}");
        self.channel = channel;
        self.ready = None;
        self.check();
        if self.ready.is_some() {
            tv_upscaling::leave(tvs);
            self.apply();
        }
        // Still here, so it failed and has said so.
        self.channel = UpdateChannel::Fork;
        self.ready = None;
    }

    fn check(&mut self) {
        let switching = self.channel != UpdateChannel::Fork;
        if let Some((_, info)) = &self.ready {
            let version = info.TargetFullRelease.Version.clone();
            return self.report("ready", Some(version), None);
        }
        self.report("checking", None, None);
        let found = self.manager().and_then(|manager| {
            let check = manager.check_for_updates()?;
            Ok((manager, check))
        });
        match found {
            Ok((manager, UpdateCheck::UpdateAvailable(mut info))) => {
                // Its deltas are made from its own builds, and Velopack would apply them to this one.
                if switching {
                    info.BaseRelease = None;
                    info.DeltasToTarget.clear();
                }
                let version = info.TargetFullRelease.Version.clone();
                log::info!("update found version={version} channel={:?}", self.channel);
                self.report("downloading", Some(version.clone()), None);
                match manager.download_updates(&info, None) {
                    Ok(()) => {
                        log::info!("update downloaded version={version}");
                        self.ready = Some((manager, *info));
                        if !switching {
                            self.report("ready", Some(version), None);
                        }
                    }
                    Err(e) => self.fail(e),
                }
            }
            Ok(_) => self.report("current", None, None),
            Err(e) => self.fail(e),
        }
    }

    fn apply(&self) {
        let Some((manager, info)) = &self.ready else {
            return;
        };
        log::info!("restarting into version={}", info.TargetFullRelease.Version);
        // Exits on success.
        if let Err(e) = manager.apply_updates_and_restart(&info.TargetFullRelease) {
            self.fail(e);
        }
    }

    fn fail(&self, error: velopack::Error) {
        log::warn!("update failed: {error}");
        self.report("error", None, Some(error.to_string()));
    }
}
