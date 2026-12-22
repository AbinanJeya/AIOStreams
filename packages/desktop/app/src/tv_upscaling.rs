//! Fork: the app's side of upscaling for a TV: its processes, its setting, and starting with Windows.

use std::path::{Path, PathBuf};
use std::process::Command;

use aiostreams_desktop_core::bridge::Outbound;
use aiostreams_desktop_core::tv_upscaling::{self, Setup, Store};

use crate::{logging, platform};

const SERVER: &str = "--upscale-server";
const WORKER: &str = "--upscale-worker";

/// `AIOSTREAMS_TV_DIR` is for trying it out beside the user's own.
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
        mpv_conf: config_dir.join("mpv/mpv.conf"),
        library: std::path::absolute(&library).unwrap_or(library),
        cache: folder.join("pieces"),
        name: platform::device_name(),
        version: env!("CARGO_PKG_VERSION"),
        bind: if std::env::var_os("AIOSTREAMS_TV_DIR").is_some() {
            "127.0.0.1"
        } else {
            "0.0.0.0"
        },
        awake: platform::keep_running,
    };
    if let Err(e) = tv_upscaling::serve(setup) {
        log::warn!("not serving: {e}");
    }
}

/// Starts the server where the setting is on and none runs yet.
pub fn start(store: &Store) {
    if !store.config().enabled || tv_upscaling::running() {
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

/// Changes the setting where asked to, then says how it stands.
pub fn answer(data_dir: PathBuf, enabled: Option<bool>, forget: bool, emit: impl Fn(Outbound)) {
    let store = store(&data_dir);
    if let Some(on) = enabled {
        if let Err(e) = store.enable(on) {
            log::warn!("upscaling for TVs: {e}");
        }
        platform::run_at_login(on.then_some(SERVER));
    }
    if forget && let Err(e) = store.forget() {
        log::warn!("upscaling for TVs: {e}");
    }
    start(&store);
    let config = store.config();
    emit(Outbound::TvUpscaling {
        enabled: config.enabled,
        code: config.enabled.then(|| store.code().ok()).flatten(),
        address: tv_upscaling::address(),
        tvs: config.tvs.into_iter().map(|tv| tv.name).collect(),
    });
}
