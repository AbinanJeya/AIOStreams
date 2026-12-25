//! Fork: picks between mpv.conf's `[upscaler-*]` profiles, the presets, and its own auto rules.

use std::time::{Duration, Instant};

use serde_json::Value;

use crate::bridge::UpscalerProfile;
use crate::mpv::{Kind, Mpv};

const PREFIX: &str = "upscaler-";
/// The preset that upscales nothing, listed whether or not mpv.conf has it.
const OFF: &str = "upscaler-off";
/// What mpv.conf's auto rules read: `yes` or `no` for anime, and anything else keeps them all
/// off, as `preset` does while a preset applies and `switching` between the two.
const FLAG: &str = "user-data/aiostreams/anime";
/// Long enough for mpv's auto profiles to act on a changed flag.
const SETTLE: Duration = Duration::from_millis(250);
/// Leaves frames out ahead of an AI filter while the video is sped up.
const SKIP: &str = "@aiostreams-skip";
/// Set while the video is sped up, for an upscaling script that then passes frames on as they are.
/// Such a script names it, or the helper that reads it.
pub const SPED_UP: &str = "AIOSTREAMS_SPED_UP";
const SPED_UP_HELPER: &str = "aiostreams_speed";
/// Past every fourth frame the lag is something else.
const MAX_SKIP: u32 = 4;

/// The script of the VapourSynth filter in `vf`, which mpv writes as `file=%12%C:/a/b.vpy`.
fn script(filters: &str) -> Option<&str> {
    let (_, rest) = filters.split_once("vapoursynth=")?;
    let (_, rest) = rest.split_once("file=")?;
    let path = &rest[..rest.find(".vpy")? + ".vpy".len()];
    let counted = path.strip_prefix('%').and_then(|p| p.split_once('%'));
    Some(
        counted
            .map_or(path, |(_, path)| path)
            .trim_start_matches('"'),
    )
}

/// Whether `filters` upscale: an AI script, or the graphics card's own scaling. Shaders count only
/// from a preset, as mpv.conf's own may do anything.
pub fn upscales(filters: &str, preset_shaders: &str) -> bool {
    let vpp = |f: &str| f.contains("vpp") && f.contains("scal");
    filters.contains("vapoursynth") || filters.split(',').any(vpp) || !preset_shaders.is_empty()
}

/// Whether an upscaling script stops on `SPED_UP`.
fn can_be_told(filters: &str) -> bool {
    cfg!(windows)
        && script(filters)
            .and_then(|file| std::fs::read_to_string(file).ok())
            .is_some_and(|script| script.contains(SPED_UP) || script.contains(SPED_UP_HELPER))
}

/// Keeps every nth frame, so that an AI filter sees about as many a second as at normal speed.
fn keep_every(speed: f64, extra: u32) -> u32 {
    if speed <= 1.0 {
        return 1;
    }
    (speed.round() as u32 + extra).clamp(1, MAX_SKIP.max(speed.round() as u32))
}

#[derive(Clone, Debug, PartialEq)]
pub enum Choice {
    /// mpv.conf's auto rules.
    Auto,
    Preset(String),
}

impl Choice {
    pub fn name(&self) -> &str {
        match self {
            Choice::Auto => "auto",
            Choice::Preset(name) => name,
        }
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        if value == "auto" {
            return Ok(Choice::Auto);
        }
        if value.starts_with(PREFIX) && !value.chars().any(char::is_whitespace) {
            return Ok(Choice::Preset(value.into()));
        }
        Err(format!("{value} is not an upscaler"))
    }
}

/// The page's settings, and whether it says anime plays.
#[derive(Clone, Debug, PartialEq)]
pub struct Defaults {
    pub playing_anime: bool,
    pub anime: Choice,
    pub live: Choice,
}

/// What the playing file's tracks say.
#[derive(Default)]
struct File {
    japanese: bool,
    /// Above 1080p, where a default preset would only cost time.
    large: bool,
}

impl File {
    fn read(tracks: &Value) -> Self {
        let mut file = File::default();
        for track in tracks.as_array().into_iter().flatten() {
            let size = |name: &str| track[name].as_u64().unwrap_or(0);
            if track["type"] == "audio" {
                file.japanese |= matches!(track["lang"].as_str(), Some("jpn" | "ja"));
            } else if track["type"] == "video" && track["albumart"] != true {
                file.large |= size("demux-w") > 1920 || size("demux-h") > 1080;
            }
        }
        file
    }
}

pub struct Upscalers {
    presets: Vec<UpscalerProfile>,
    off_in_conf: bool,
    defaults: Defaults,
    file: File,
    /// Picked in the player for what plays, over the settings.
    picked: Option<Choice>,
    /// Too slow for this file.
    blocked: bool,
    /// Picked again after being too slow, so left alone.
    insisted: bool,
    applied: Option<String>,
    flag: &'static str,
    speed: f64,
    /// Every which frame `SKIP` keeps, 1 without it.
    keeping: u32,
    /// Left out on top, where this speed was still too much.
    extra: u32,
    /// Whether `SPED_UP` is set.
    told: bool,
    /// What the page was last told.
    running: bool,
    /// Whether an AI script is on.
    ai: bool,
    slow_ones: Vec<String>,
    /// An AI script that is on but does nothing, as its model is not ready: true while it is made
    /// so, and false where it can't be.
    unready: Option<bool>,
    /// What was picked, blocked and insisted on before a comparison, which puts it back.
    held: Option<(Option<Choice>, bool, bool)>,
}

pub fn presets(mpv: &Mpv) -> Vec<UpscalerProfile> {
    let list = json(mpv, "profile-list");
    let mut presets: Vec<_> = list
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|profile| {
            let name = profile["name"].as_str()?;
            let rest = name.strip_prefix(PREFIX)?;
            let label = profile["profile-desc"]
                .as_str()
                .filter(|d| !d.is_empty())
                .map_or_else(|| rest.replace('-', " "), String::from);
            let filters = (profile["options"].as_array().into_iter().flatten())
                .rfind(|option| option["key"] == "vf")
                .and_then(|option| option["value"].as_str())
                .unwrap_or_default();
            Some(UpscalerProfile {
                name: name.into(),
                label,
                filters: filters.into(),
            })
        })
        .collect();
    // mpv lists the newest profile first; the menu follows mpv.conf's order.
    presets.reverse();
    presets
}

fn json(mpv: &Mpv, name: &str) -> Value {
    match mpv.get_property(name, Kind::Json) {
        Some(Value::String(s)) => serde_json::from_str(&s).unwrap_or(Value::Null),
        Some(v) => v,
        None => Value::Null,
    }
}

impl Upscalers {
    pub fn new(presets: Vec<UpscalerProfile>) -> Self {
        let mut upscalers = Self {
            presets: Vec::new(),
            off_in_conf: false,
            defaults: Defaults {
                playing_anime: false,
                anime: Choice::Auto,
                live: Choice::Auto,
            },
            file: File::default(),
            picked: None,
            blocked: false,
            insisted: false,
            applied: None,
            flag: "",
            speed: 1.0,
            keeping: 1,
            extra: 0,
            told: false,
            running: false,
            ai: false,
            slow_ones: Vec::new(),
            unready: None,
            held: None,
        };
        upscalers.set_presets(presets);
        upscalers
    }

    pub fn set_presets(&mut self, mut presets: Vec<UpscalerProfile>) {
        self.off_in_conf = presets.iter().any(|p| p.name == OFF);
        // Last, wherever it was.
        presets.sort_by_key(|p| p.name == OFF);
        if !presets.is_empty() && !self.off_in_conf {
            presets.push(UpscalerProfile {
                name: OFF.into(),
                label: "Off".into(),
                filters: String::new(),
            });
        }
        self.presets = presets;
    }

    pub fn report(&self) -> crate::bridge::Outbound {
        crate::bridge::Outbound::PlayerUpscalers {
            profiles: self.presets.clone(),
            active: self.applied.clone(),
            picked: self.picked.as_ref().map(|choice| match choice {
                Choice::Auto => "auto".into(),
                Choice::Preset(name) => name.clone(),
            }),
            slow: self.blocked,
            running: self.running,
            slow_ones: self.slow_ones.clone(),
            too_large: (self.presets.iter())
                .filter(|p| self.file.large && p.filters.contains("vapoursynth"))
                .map(|p| p.name.clone())
                .collect(),
            preparing: self.unready == Some(true) && self.ai,
            compares: true,
        }
    }

    pub fn check(&self, choice: &Choice) -> Result<(), String> {
        match choice {
            Choice::Preset(name) if !self.has(name) => {
                Err(format!("mpv.conf has no profile {name}"))
            }
            _ => Ok(()),
        }
    }

    pub fn filters(&self, name: &str) -> String {
        let preset = self.presets.iter().find(|p| p.name == name);
        preset.map(|p| p.filters.clone()).unwrap_or_default()
    }

    /// Above 1080p, which is more than an AI script can keep up with.
    pub fn large(&self) -> bool {
        self.file.large
    }

    /// What is on: a preset, or mpv.conf's own rules.
    pub fn on(&self) -> Choice {
        self.applied.clone().map_or(Choice::Auto, Choice::Preset)
    }

    pub fn set_unready(&mut self, unready: Option<bool>) {
        self.unready = unready;
    }

    /// mpv gave up on a filter. Whether that was an AI script which seemed to run.
    pub fn failed(&mut self, mpv: &Mpv) -> bool {
        self.look(mpv);
        if !self.ai || self.unready.is_some() {
            return false;
        }
        self.unready = Some(false);
        self.look(mpv)
    }

    /// Before a comparison.
    pub fn hold(&mut self) {
        self.held = Some((self.picked.clone(), self.blocked, self.insisted));
    }

    /// For a comparison; `None` is without an upscaler. `refresh` applies it.
    pub fn show(&mut self, choice: Option<Choice>) {
        self.blocked = false;
        self.picked = Some(choice.unwrap_or_else(|| Choice::Preset(OFF.into())));
    }

    /// After a comparison. `refresh` applies it.
    pub fn put_back(&mut self) {
        if let Some((picked, blocked, insisted)) = self.held.take() {
            self.picked = picked;
            self.blocked = blocked;
            self.insisted = insisted;
        }
    }

    /// Looks whether an upscaler runs now, and returns whether that changed.
    pub fn look(&mut self, mpv: &Mpv) -> bool {
        let text = |name| match mpv.get_property(name, Kind::String) {
            Some(Value::String(s)) => s,
            _ => String::new(),
        };
        let shaders = match &self.applied {
            Some(name) if name != OFF => text("glsl-shaders"),
            _ => String::new(),
        };
        let filters = text("vf");
        let ai = filters.contains("vapoursynth");
        let idle = self.told || (ai && self.unready.is_some());
        let running = !idle && upscales(&filters, &shaders);
        let changed = (running, ai) != (self.running, self.ai);
        (self.running, self.ai) = (running, ai);
        changed
    }

    /// Whether anything changed; `refresh` applies it.
    pub fn set_defaults(&mut self, defaults: Defaults) -> bool {
        let changed = self.defaults != defaults || self.flag.is_empty();
        if self.defaults.playing_anime != defaults.playing_anime {
            log::info!("set anime={}", defaults.playing_anime);
        }
        self.defaults = defaults;
        changed
    }

    /// `None` goes back to the settings' choice.
    pub fn pick(&mut self, choice: Option<Choice>) -> Result<(), String> {
        if let Some(choice) = &choice {
            self.check(choice)?;
        }
        self.insisted |= self.blocked;
        self.blocked = false;
        self.picked = choice;
        Ok(())
    }

    /// Before another file, which a pick does not carry over to.
    pub fn forget_file(&mut self) {
        self.file = File::default();
        self.picked = None;
        self.blocked = false;
        self.insisted = false;
        self.slow_ones.clear();
        self.unready = None;
        self.held = None;
    }

    /// Also for the next of a queue, which keeps what was picked.
    pub fn file_opened(&mut self, mpv: &Mpv) {
        self.file = File::read(&json(mpv, "track-list"));
        self.blocked = false;
        self.insisted = false;
        self.slow_ones.clear();
        self.unready = None;
    }

    /// Whether this takes the upscaler off.
    pub fn too_slow(&mut self) -> bool {
        if let Choice::Preset(name) = self.wanted()
            && name != OFF
            && !self.slow_ones.contains(&name)
        {
            self.slow_ones.push(name);
        }
        let block = !self.insisted && !self.blocked && self.wanted() != Choice::Preset(OFF.into());
        self.blocked |= block;
        block
    }

    /// Tells an upscaling script to stop while the video is sped up, or, where it can't be told,
    /// leaves out frames to match the speed. Adding or taking off `SKIP` keeps the AI filter's
    /// model loaded, which switching the upscaler off and on again would not.
    pub fn pace(&mut self, mpv: &Mpv) -> Result<(), String> {
        let speed = mpv.get_property("speed", Kind::Double);
        let speed = speed.and_then(|v| v.as_f64()).unwrap_or(1.0);
        // A comparison's one frame is upscaled whatever the speed.
        let speed = if self.held.is_some() { 1.0 } else { speed };
        if speed != self.speed {
            self.speed = speed;
            self.extra = 0;
        }
        let filters = match mpv.get_property("vf", Kind::String) {
            Some(Value::String(s)) => s,
            _ => String::new(),
        };
        // A profile put on or undone meanwhile may have taken it off.
        if !filters.contains(SKIP) {
            self.keeping = 1;
        }
        let mut keep = if filters.contains("vapoursynth") {
            keep_every(speed, self.extra)
        } else {
            1
        };
        let told = keep > 1 && can_be_told(&filters);
        if told != self.told {
            // SAFETY: Windows guards its environment; elsewhere no such script exists.
            #[cfg(windows)]
            unsafe {
                if told {
                    std::env::set_var(SPED_UP, "1");
                } else {
                    std::env::remove_var(SPED_UP);
                }
            }
            self.told = told;
            log::info!("upscaling speed={speed} on={}", !told);
        }
        if told {
            // Leaves frames out as well only where that alone was too slow.
            let enough = u32::from(keep_every(speed, 0) == 1);
            keep = 1 + self.extra - enough;
        }
        if keep == self.keeping {
            return Ok(());
        }
        if self.keeping > 1 {
            mpv.command(&["vf", "remove", SKIP])?;
            self.keeping = 1;
        }
        if keep > 1 {
            let filter = format!("{SKIP}:lavfi=[framestep=step={keep}]");
            mpv.command(&["vf", "pre", &filter])?;
            self.keeping = keep;
        }
        log::info!("upscaling speed={speed} every={keep}");
        Ok(())
    }

    /// Too slow while sped up, which says nothing about normal speed: leaves out more instead of
    /// taking the upscaler off. False at normal speed.
    pub fn too_slow_sped_up(&mut self, mpv: &Mpv) -> Result<bool, String> {
        if self.speed <= 1.0 {
            return Ok(false);
        }
        self.extra = (self.extra + 1).min(MAX_SKIP);
        self.pace(mpv)?;
        Ok(true)
    }

    fn has(&self, name: &str) -> bool {
        self.presets.iter().any(|p| p.name == name)
    }

    fn wanted(&self) -> Choice {
        if self.presets.is_empty() {
            return Choice::Auto;
        }
        if self.blocked {
            return Choice::Preset(OFF.into());
        }
        if let Some(picked) = &self.picked {
            return picked.clone();
        }
        let default = if self.defaults.playing_anime || self.file.japanese {
            &self.defaults.anime
        } else {
            &self.defaults.live
        };
        match default {
            Choice::Preset(name) if !self.has(name) => Choice::Auto,
            Choice::Preset(name) if self.file.large && name != OFF => Choice::Auto,
            choice => choice.clone(),
        }
    }

    /// Applies what is wanted now. mpv may apply one auto profile before it undoes another, which
    /// would drop the new one's filters, so the auto rules are all off while anything changes.
    pub fn refresh(&mut self, mpv: &Mpv) -> Result<(), String> {
        let (preset, flag) = match self.wanted() {
            Choice::Preset(name) => (Some(name), "preset"),
            Choice::Auto if self.defaults.playing_anime => (None, "yes"),
            Choice::Auto => (None, "no"),
        };
        if preset == self.applied && flag == self.flag {
            return Ok(());
        }
        // What comes on next says so itself.
        self.unready = None;
        // Else a profile could keep it as part of what it later puts back.
        if self.keeping > 1 {
            mpv.command(&["vf", "remove", SKIP])?;
            self.keeping = 1;
        }
        if let Some(old) = self.applied.take()
            && (old != OFF || self.off_in_conf)
        {
            mpv.command(&["apply-profile", &old, "restore"])?;
        }
        if matches!(self.flag, "yes" | "no") {
            mpv.set_property(FLAG, "switching")?;
            if mpv.get_property("idle-active", Kind::Flag) != Some(Value::Bool(true)) {
                std::thread::sleep(SETTLE);
            }
        }
        mpv.set_property(FLAG, flag)?;
        self.flag = flag;
        log::info!("upscaler profile={}", preset.as_deref().unwrap_or("auto"));
        if let Some(name) = preset {
            if name != OFF || self.off_in_conf {
                mpv.command(&["apply-profile", &name])?;
            }
            self.applied = Some(name);
        }
        self.pace(mpv)
    }
}

const CHECK_EVERY: Duration = Duration::from_secs(5);
/// Of the frames that should have shown.
const MISSING_PERCENT: f64 = 20.0;
/// Fewer frames than this in a check is a model loading, which says nothing about its speed.
const MIN_FRAMES: f64 = 5.0;
/// Checks in a row: loading a model holds frames up for one.
const SLOW_CHECKS: u8 = 2;

struct Reading {
    at: Instant,
    drops: f64,
    time: f64,
}

/// Notices when an upscaler of the user's can't keep up: mpv then shows every frame late more often
/// than it drops them, so the video falls behind the clock.
#[derive(Default)]
pub struct DropWatch {
    last: Option<Reading>,
    /// The filters and shaders last seen; a change starts over.
    seen: String,
    slow: u8,
}

impl DropWatch {
    /// A seek, a pause or a wait for the network, across which nothing can be told.
    pub fn disturbed(&mut self) {
        self.last = None;
    }

    /// The upscaler takes a moment to catch up, which isn't held against it.
    pub fn speed_changed(&mut self) {
        self.last = None;
        self.slow = 0;
    }

    /// `ours` is a filter of the app's own, which is no upscaler.
    pub fn too_slow(&mut self, mpv: &Mpv, ours: &str) -> bool {
        let now = Instant::now();
        if (self.last.as_ref()).is_some_and(|last| now < last.at + CHECK_EVERY) {
            return false;
        }
        let number = |name| mpv.get_property(name, Kind::Double)?.as_f64();
        let on = |name| mpv.get_property(name, Kind::Flag) == Some(Value::Bool(true));
        let (Some(drops), Some(time)) = (number("frame-drop-count"), number("time-pos")) else {
            // Nothing plays, so there is nothing to look at for a while either.
            self.last = Some(Reading {
                at: now,
                drops: 0.0,
                time: f64::MAX,
            });
            return false;
        };
        let text = |name| match mpv.get_property(name, Kind::String) {
            Some(Value::String(s)) => s,
            _ => String::new(),
        };
        let filters = text("vf");
        let shaders = if text(FLAG) == "preset" {
            text("glsl-shaders")
        } else {
            String::new()
        };
        let ours_only = filters.starts_with(ours) && !filters.contains(',');
        let upscaling = !shaders.is_empty() || !(filters.is_empty() || ours_only);
        let waiting = on("pause") || on("paused-for-cache") || on("seeking");
        if !upscaling || waiting {
            self.last = Some(Reading {
                at: now,
                drops,
                time,
            });
            self.seen.clear();
            return false;
        }
        let fps = number("container-fps").unwrap_or(24.0);
        let speed = number("speed").unwrap_or(1.0);
        let reading = Reading {
            at: now,
            drops,
            time,
        };
        self.check(format!("{filters}\n{shaders}"), reading, fps, speed)
    }

    fn check(&mut self, seen: String, now: Reading, fps: f64, speed: f64) -> bool {
        let (at, drops, time) = (now.at, now.drops, now.time);
        let last = self.last.replace(now);
        if self.seen != seen {
            self.seen = seen;
            self.slow = 0;
            return false;
        }
        let Some(last) = last else {
            return false;
        };
        let played = (time - last.time) * fps;
        if played < MIN_FRAMES {
            return false;
        }
        let expected = (at - last.at).as_secs_f64() * speed * fps;
        let missing = (expected - played).max(0.0) + (drops - last.drops).max(0.0);
        if missing * 100.0 < expected * MISSING_PERCENT {
            self.slow = 0;
            return false;
        }
        self.slow += 1;
        log::info!("upscaling slow: {missing:.0} of {expected:.0} frames late or dropped");
        if self.slow < SLOW_CHECKS {
            return false;
        }
        self.slow = 0;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn preset(name: &str) -> Choice {
        Choice::Preset(name.into())
    }

    fn upscalers() -> Upscalers {
        let profile = |name: &str| UpscalerProfile {
            name: name.into(),
            label: name.into(),
            filters: "vapoursynth=file=a.vpy".into(),
        };
        let mut u = Upscalers::new(vec![profile("upscaler-a"), profile("upscaler-l")]);
        u.defaults.anime = preset("upscaler-a");
        u.defaults.live = preset("upscaler-l");
        u
    }

    #[test]
    fn defaults_follow_what_plays() {
        let mut u = upscalers();
        assert_eq!(u.wanted(), preset("upscaler-l"));
        u.file = File::read(&json!([{"type": "audio", "lang": "jpn"}]));
        assert_eq!(u.wanted(), preset("upscaler-a"));
        u.file = File::default();
        u.defaults.playing_anime = true;
        assert_eq!(u.wanted(), preset("upscaler-a"));
        u.file = File::read(&json!([{"type": "video", "demux-w": 3840, "demux-h": 2160}]));
        assert_eq!(u.wanted(), Choice::Auto);
        u.defaults.anime = preset("upscaler-gone");
        u.file = File::default();
        assert_eq!(u.wanted(), Choice::Auto);
    }

    #[test]
    fn a_pick_beats_the_settings_until_too_slow() {
        let mut u = upscalers();
        u.pick(Some(Choice::Auto)).unwrap();
        assert_eq!(u.wanted(), Choice::Auto);
        assert!(u.pick(Some(preset("upscaler-gone"))).is_err());
        assert!(u.too_slow());
        assert_eq!(u.wanted(), preset(OFF));
        u.pick(Some(preset("upscaler-a"))).unwrap();
        assert!(!u.too_slow());
        assert_eq!(u.wanted(), preset("upscaler-a"));
        assert_eq!(u.slow_ones, ["upscaler-a"]);
        u.forget_file();
        assert_eq!(u.wanted(), preset("upscaler-l"));
        assert!(u.slow_ones.is_empty());
    }

    #[test]
    fn a_comparison_puts_back_what_was_on() {
        let mut u = upscalers();
        assert!(u.too_slow());
        u.hold();
        u.show(None);
        assert_eq!(u.wanted(), preset(OFF));
        u.show(Some(preset("upscaler-a")));
        assert_eq!(u.wanted(), preset("upscaler-a"));
        u.put_back();
        assert!(u.blocked && u.picked.is_none());
        assert_eq!(u.wanted(), preset(OFF));
        // Kept instead, by picking it once all is put back.
        u.pick(Some(preset("upscaler-a"))).unwrap();
        assert_eq!(u.wanted(), preset("upscaler-a"));
    }

    #[test]
    fn leaves_out_frames_only_when_sped_up() {
        let kept = |speeds: &[f64], extra| -> Vec<u32> {
            speeds.iter().map(|s| keep_every(*s, extra)).collect()
        };
        assert_eq!(
            kept(&[0.5, 1.0, 1.25, 1.5, 2.0, 3.0], 0),
            [1, 1, 1, 2, 2, 3]
        );
        assert_eq!(
            kept(&[0.5, 1.0, 1.25, 2.0, 3.0, 8.0], 2),
            [1, 1, 3, 4, 4, 8]
        );
    }

    #[test]
    fn finds_the_script() {
        let path = "C:/mpv-ai/a b.vpy";
        for file in [
            "%17%C:/mpv-ai/a b.vpy",
            "C:/mpv-ai/a b.vpy",
            "\"C:/mpv-ai/a b.vpy\"",
        ] {
            let vf = format!("@x:lavfi=[null],@ai:vapoursynth=file={file}:buffered-frames=8");
            assert_eq!(script(&vf), Some(path));
        }
        assert_eq!(script("@vsr:d3d11vpp=scale=1.3"), None);
    }

    #[test]
    fn knows_what_upscales() {
        assert!(upscales("@ai:vapoursynth=file=C:/a.vpy", ""));
        assert!(upscales(
            "@aiostreams-dovi:format=dolbyvision=no,@vsr:d3d11vpp=scale=1.3333:scaling-mode=nvidia",
            ""
        ));
        assert!(upscales("", "~~/shaders/x.glsl"));
        assert!(!upscales("", ""));
        assert!(!upscales("@aiostreams-dovi:format=dolbyvision=no", ""));
    }

    #[test]
    fn no_presets_leaves_mpv_conf_alone() {
        let mut u = Upscalers::new(Vec::new());
        u.defaults.live = preset("upscaler-a");
        assert_eq!(u.wanted(), Choice::Auto);
    }

    #[test]
    fn slow_only_when_it_lasts() {
        let start = Instant::now();
        let mut w = DropWatch::default();
        let mut at = |vf: &str, clock: u64, drops, time| {
            let at = start + Duration::from_secs(clock);
            w.check(vf.into(), Reading { at, drops, time }, 24.0, 1.0)
        };
        // Dropped frames, with a good check in between.
        assert!(!at("a", 5, 0.0, 5.0));
        assert!(!at("a", 10, 60.0, 10.0));
        assert!(!at("a", 15, 61.0, 15.0));
        assert!(!at("a", 20, 100.0, 20.0));
        // Another upscaler starts over, falls behind the clock, then loads for a while.
        assert!(!at("b", 25, 100.0, 22.0));
        assert!(!at("b", 30, 100.0, 24.0));
        assert!(!at("b", 60, 100.0, 24.0));
        assert!(at("b", 65, 100.0, 26.0));
        // Late once, then sped up and back: that one doesn't count any more.
        let read = |clock, time| Reading {
            at: start + Duration::from_secs(clock),
            drops: 100.0,
            time,
        };
        assert!(!w.check("b".into(), read(70, 28.0), 24.0, 1.0));
        w.speed_changed();
        assert!(!w.check("b".into(), read(75, 30.0), 24.0, 1.0));
        assert!(!w.check("b".into(), read(80, 32.0), 24.0, 1.0));
        assert!(w.check("b".into(), read(85, 34.0), 24.0, 1.0));
    }
}
