//! Fork: the app's side of upscaling for a TV: its processes, its setting, and starting with Windows.

use std::path::{Path, PathBuf};
use std::process::Command;

use aiostreams_desktop_core::bridge::Outbound;
use aiostreams_desktop_core::tv_upscaling::{self, Setup, Store};

use crate::{ai_upscalers, logging, platform};

const SERVER: &str = "--upscale-server";
const WORKER: &str = "--upscale-worker";

/// `AIOSTREAMS_TV_DIR` and the like are for trying it out beside the user's own.
fn folder(data_dir: &Path) -> PathBuf {
    std::env::var_os("AIOSTREAMS_TV_DIR")
        .map_or_else(|| data_dir.join("tv-upscaling"), PathBuf::from)
}

pub fn store(data_dir: &Path) -> Store {
    Store::new(folder(data_dir))
}

/// Whether this process is the server or a worker, which has then run and ended.
pub fn ran(config_dir: &Path, data_dir: &Path) -> bool {
    match std::env::args().nth(1).as_deref() {
        Some(SERVER) => {
            serve(config_dir, data_dir);
            true
        }
        Some(WORKER) => std::process::exit(tv_upscaling::work(|library| {
            #[cfg(windows)]
            platform::load_vulkan_loader(library);
            #[cfg(not(windows))]
            let _ = library;
        })),
        _ => false,
    }
}

fn serve(config_dir: &Path, data_dir: &Path) {
    let folder = folder(data_dir);
    // An update replaces the folder the app is in.
    let _ = std::fs::create_dir_all(&folder).and_then(|()| std::env::set_current_dir(&folder));
    logging::init(&folder.join("logs"));
    let Some(library) = platform::libmpv_candidates()
        .into_iter()
        .find(|p| p.exists())
    else {
        log::error!("libmpv was not found");
        return;
    };
    let setup = Setup {
        store: store(data_dir),
        mpv_conf: std::env::var_os("AIOSTREAMS_TV_MPV_CONF")
            .map_or_else(|| config_dir.join("mpv/mpv.conf"), PathBuf::from),
        own_presets: ai_upscalers::ai_conf,
        library: std::path::absolute(&library).unwrap_or(library),
        cache: folder.join("pieces"),
        // Trying it out keeps its pieces beside its settings.
        drives: if std::env::var_os("AIOSTREAMS_TV_DIR").is_some() {
            || Vec::new()
        } else {
            platform::drives
        },
        // Another port lets a copy for trying things run beside the user's own.
        port: std::env::var("AIOSTREAMS_TV_PORT")
            .ok()
            .and_then(|p| p.parse().ok())
            .unwrap_or(tv_upscaling::PORT),
        name: platform::device_name(),
        version: env!("CARGO_PKG_VERSION"),
        bind: if std::env::var_os("AIOSTREAMS_TV_DIR").is_some() {
            "127.0.0.1"
        } else {
            "0.0.0.0"
        },
        awake: platform::keep_running,
        idle: if std::env::var_os("AIOSTREAMS_TV_DIR").is_some() {
            |_| std::env::var_os("AIOSTREAMS_TV_IDLE").is_some()
        } else {
            platform::unused
        },
    };
    if let Err(e) = tv_upscaling::serve(setup) {
        log::warn!("not serving: {e}");
    }
}

/// Starts the server where the setting is on and none runs yet.
pub fn start(store: &Store) {
    if !store.config().enabled {
        return;
    }
    // Back from the official app, for which `leave` took it out.
    platform::run_at_login(Some(SERVER));
    if tv_upscaling::running() {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let mut command = Command::new(exe);
    command.arg(SERVER);
    if let Err(e) = command.spawn() {
        log::warn!("upscaling for TVs: {e}");
    }
}

/// Before the official app takes this one's place: it knows no server, so it would open its window
/// each time Windows starts.
pub fn leave(store: &Store) {
    if store.config().enabled {
        store.hold();
        platform::run_at_login(None);
    }
}

/// Changes the setting where asked to, then says how it stands.
pub fn answer(
    data_dir: PathBuf,
    enabled: Option<bool>,
    forget: bool,
    drive: Option<String>,
    emit: impl Fn(Outbound),
) {
    let store = store(&data_dir);
    if let Some(on) = enabled {
        if let Err(e) = store.enable(on) {
            log::warn!("upscaling for TVs: {e}");
        }
        platform::run_at_login(on.then_some(SERVER));
    }
    let drives = platform::drives();
    if let Some(drive) = drive.filter(|d| drives.iter().any(|(p, _)| p.as_path() == Path::new(d)))
        && let Err(e) = store.keep_on(&drive)
    {
        log::warn!("upscaling for TVs: {e}");
    }
    if forget && let Err(e) = store.forget() {
        log::warn!("upscaling for TVs: {e}");
    }
    start(&store);
    let config = store.config();
    let roomiest = drives.iter().max_by_key(|(_, free)| *free);
    let drive = config
        .drive
        .as_ref()
        .and_then(|d| drives.iter().find(|(p, _)| p.as_path() == Path::new(d)))
        .or(roomiest)
        .map(|(path, _)| path.display().to_string());
    emit(Outbound::TvUpscaling {
        drive,
        drives: drives
            .iter()
            .map(|(path, free)| (path.display().to_string(), *free))
            .collect(),
        enabled: config.enabled,
        code: config.enabled.then(|| store.code().ok()).flatten(),
        address: tv_upscaling::address(),
        tvs: config.tvs.into_iter().map(|tv| tv.name).collect(),
    });
}
