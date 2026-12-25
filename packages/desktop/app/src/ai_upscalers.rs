//! Fork: the app's side of the AI upscalers it brings along: whether this computer can run them,
//! and what the player and the page get of them.

use std::sync::atomic::AtomicBool;

pub use platform::*;

/// Whether a video plays, which fetching them waits for.
pub static PLAYING: AtomicBool = AtomicBool::new(false);

#[cfg(all(windows, target_arch = "x86_64"))]
mod platform {
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, LazyLock, OnceLock};

    use aiostreams_desktop_core::ai_upscalers::{Conditions, Place, Setup, has_own};
    use aiostreams_desktop_core::bridge::Outbound;

    use crate::platform::{self, NvidiaRtx};

    /// The first driver that runs the engine, as in 580.00.
    const DRIVER: u32 = 58000;

    /// None where mpv.conf has upscalers of its own.
    static PLACE: OnceLock<Place> = OnceLock::new();
    static SETUP: OnceLock<Setup> = OnceLock::new();
    static CARD: LazyLock<NvidiaRtx> = LazyLock::new(|| {
        let card = platform::nvidia_rtx();
        log::info!("NVIDIA RTX card: {card:?}");
        card
    });

    fn place(data_dir: &Path) -> Place {
        Place::new(data_dir.join("upscalers"))
    }

    /// Before anything loads libmpv, which reads its environment once.
    pub fn init(config_dir: &Path, data_dir: &Path) {
        let conf = std::fs::read_to_string(config_dir.join("mpv/mpv.conf"));
        if has_own(&conf.unwrap_or_default()) {
            return;
        }
        let place = place(data_dir);
        platform::set_environment("VSSCRIPT_PATH", place.vsscript().as_os_str());
        let _ = PLACE.set(place);
    }

    /// Where they can run.
    fn ready_place() -> Option<&'static Place> {
        PLACE.get().filter(|_| CARD.driver >= Some(DRIVER))
    }

    /// The profiles for mpv to read before mpv.conf, and whether more may follow.
    pub fn profiles() -> (Vec<PathBuf>, bool) {
        let Some(place) = PLACE.get().filter(|_| CARD.driver.is_some()) else {
            return (Vec::new(), false);
        };
        let read = place.profiles(CARD.draws && platform::nvidia_scales());
        let read = read.unwrap_or_else(|e| {
            log::warn!("AI upscalers: {e}");
            Vec::new()
        });
        (read, ready_place().is_some())
    }

    /// For a TV, on a computer whose mpv.conf has none.
    pub fn ai_conf() -> Option<String> {
        ready_place()?.ai_conf()
    }

    /// Fetches them where they can run and are not there; `add` then gets their profiles.
    pub fn begin(
        emit: Arc<dyn Fn(Outbound) + Send + Sync>,
        add: impl Fn(PathBuf) + Send + Sync + 'static,
    ) {
        let Some(place) = ready_place() else { return };
        let conditions = Conditions {
            free: platform::free_space,
            metered: platform::metered,
            card_free: || platform::nvidia_busy().is_some_and(|percent| percent < 40),
        };
        let setup = Setup::new(place.clone(), conditions, &super::PLAYING, emit, add);
        setup.begin();
        let _ = SETUP.set(setup);
    }

    pub fn answer(on: Option<bool>, emit: impl Fn(Outbound)) {
        if let Some(setup) = SETUP.get() {
            return setup.answer(on);
        }
        let state = match (PLACE.get(), CARD.driver) {
            (None, _) => "own",
            (_, None) => "unsupported",
            _ => "driver",
        };
        emit(Outbound::AiUpscalers {
            state,
            done: 0,
            total: 0,
        });
    }

    pub fn remove(data_dir: &Path) {
        place(data_dir).remove();
    }
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
mod platform {
    use std::path::{Path, PathBuf};
    use std::sync::Arc;

    use aiostreams_desktop_core::bridge::Outbound;

    pub fn init(_config_dir: &Path, _data_dir: &Path) {}

    pub fn profiles() -> (Vec<PathBuf>, bool) {
        (Vec::new(), false)
    }

    pub fn ai_conf() -> Option<String> {
        None
    }

    pub fn begin(
        _emit: Arc<dyn Fn(Outbound) + Send + Sync>,
        _add: impl Fn(PathBuf) + Send + Sync + 'static,
    ) {
    }

    /// The page asks on Windows alone.
    pub fn answer(_on: Option<bool>, _emit: impl Fn(Outbound)) {}

    #[cfg(windows)]
    pub fn remove(_data_dir: &Path) {}
}
