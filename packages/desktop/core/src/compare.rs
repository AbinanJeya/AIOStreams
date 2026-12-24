//! Fork: the player's Compare, which takes the paused frame with an upscaler and without.
//!
//! An AI script gets the frame as a picture in a process of its own: making its model ready for a
//! new size takes minutes, for which mpv answers nothing, and then neither would the app.

use std::collections::VecDeque;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Write;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::bridge::Outbound;
use crate::mpv::{Kind, Mpv};
use crate::player::Emit;
use crate::tv_upscaling::{Job, accept};
use crate::upscalers::{Choice, SPED_UP, upscales};

const PATH: &str = "/comparison/";
const KEPT: usize = 16;
/// How often to look for the frame.
pub const LOOK_EVERY: Duration = Duration::from_millis(150);
/// mpv draws the paused frame again a moment after its filters change.
const REDRAW: Duration = Duration::from_millis(300);
/// Longest wait for the original, whose size may not be what the file says.
const ORIGINAL_WAIT: Duration = Duration::from_secs(4);
/// By then mpv.conf's own rules have put a filter on, if they do.
const RULES_WAIT: Duration = Duration::from_secs(2);
/// For filters that keep the size, which only a picture that stays changed tells of.
const SAME_SIZE_WAIT: Duration = Duration::from_secs(8);
/// An AI model can take minutes to be made ready for a new size.
const LONGEST: Duration = Duration::from_secs(900);

type Image = (String, Arc<Vec<u8>>);

static IMAGES: Mutex<VecDeque<Image>> = Mutex::new(VecDeque::new());
static TAKEN: AtomicU64 = AtomicU64::new(0);

/// The JPEG at a `/comparison/<n>.jpg` path the page was sent.
pub fn image(path: &str) -> Option<Vec<u8>> {
    let images = IMAGES.lock().ok()?;
    let (_, jpeg) = images.iter().find(|(kept, _)| kept == path)?;
    Some(jpeg.to_vec())
}

fn keep(jpeg: Vec<u8>) -> String {
    let path = format!("{PATH}{}.jpg", TAKEN.fetch_add(1, Ordering::Relaxed));
    if let Ok(mut images) = IMAGES.lock() {
        images.push_back((path.clone(), Arc::new(jpeg)));
        while images.len() > KEPT {
            images.pop_front();
        }
    }
    path
}

/// Where the frame goes, and what is made of it.
fn folder() -> PathBuf {
    std::env::temp_dir().join(format!("aiostreams-compare-{}", std::process::id()))
}

struct Shot {
    jpeg: Vec<u8>,
    size: (u32, u32),
    hash: u64,
}

impl Shot {
    /// The frame on screen as its filters left it, without subtitles.
    fn take(mpv: &Mpv) -> Option<Self> {
        let file = folder().join("frame.jpg");
        let taken = mpv.command(&["screenshot-to-file", &file.to_string_lossy(), "video"]);
        let jpeg = taken.ok().and_then(|()| std::fs::read(&file).ok());
        let _ = std::fs::remove_file(&file);
        let jpeg = jpeg?;
        let size = jpeg_size(&jpeg)?;
        let mut hasher = DefaultHasher::new();
        jpeg.hash(&mut hasher);
        Some(Self {
            jpeg,
            size,
            hash: hasher.finish(),
        })
    }
}

/// Width and height, from the frame header.
fn jpeg_size(jpeg: &[u8]) -> Option<(u32, u32)> {
    let mut at = 2;
    loop {
        let [0xff, marker, high, low] = *jpeg.get(at..at + 4)? else {
            return None;
        };
        // Start of frame, leaving out the tables that share its range.
        if matches!(marker, 0xc0..=0xcf) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            let of = |i: usize| {
                Some(u32::from(u16::from_be_bytes([
                    *jpeg.get(i)?,
                    *jpeg.get(i + 1)?,
                ])))
            };
            return Some((of(at + 7)?, of(at + 5)?));
        }
        at += 2 + usize::from(u16::from_be_bytes([high, low]));
    }
}

/// What the caller has the player do.
#[derive(Debug, PartialEq)]
pub enum Ask {
    Nothing,
    /// No upscaler.
    Off,
    On(Choice),
}

enum Step {
    /// Taking what is on as the comparison starts.
    Now,
    /// Waiting for the frame without an upscaler, which each one in the player starts from: only
    /// then does another picture mean that the new one is up.
    Original,
    /// The player shows the frame upscaled.
    Player {
        /// A changed picture of the same size, and since when.
        changed: Option<(u64, Instant)>,
    },
    Helper(Helper),
    Done,
}

#[derive(Clone, Copy)]
struct Original {
    hash: u64,
    size: (u32, u32),
    /// The video's own, which differ from the picture's where its pixels aren't square.
    width: u32,
    height: u32,
}

/// Upscales the frame's picture with an AI script.
struct Helper {
    child: Child,
    /// It ends once this closes.
    _control: std::net::TcpStream,
}

impl Helper {
    const PICTURE: &str = "frame.png";
    const LOG: &str = "helper.log";

    fn start(library: &Path, vf: &str, original: &Original) -> Result<Self, String> {
        let text = |e: std::io::Error| e.to_string();
        let dir = folder();
        let made = dir.join("made");
        let _ = std::fs::remove_dir_all(&made);
        std::fs::create_dir_all(&made).map_err(text)?;
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(text)?;
        let path = |p: &Path| p.to_string_lossy().replace('\\', "/");
        let options = [
            ("config", "no".into()),
            ("ytdl", "no".into()),
            ("load-scripts", "no".into()),
            ("vo", "image".into()),
            ("vo-image-format", "jpg".into()),
            ("vo-image-jpeg-quality", "95".into()),
            ("vo-image-outdir", path(&made)),
            ("vf", filters(vf, original)),
        ];
        let job = Job {
            library: library.to_owned(),
            url: path(&dir.join(Self::PICTURE)),
            options: options.map(|(k, v)| (k.to_owned(), v)).into(),
            control: listener.local_addr().map_err(text)?.port(),
        };
        let log = std::fs::File::create(dir.join(Self::LOG)).map_err(text)?;
        let mut command = Command::new(std::env::current_exe().map_err(text)?);
        command
            .arg("--upscale-worker")
            .env_remove(SPED_UP)
            .stdin(Stdio::piped())
            .stdout(log)
            .stderr(Stdio::null());
        hide(&mut command);
        let mut child = command.spawn().map_err(text)?;
        let told = (|| {
            let job = serde_json::to_vec(&job).map_err(|e| e.to_string())?;
            let mut input = child.stdin.take().ok_or("no input")?;
            input.write_all(&job).map_err(text)?;
            drop(input);
            accept(&listener)
        })();
        match told {
            Ok(control) => Ok(Self {
                child,
                _control: control,
            }),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(e)
            }
        }
    }

    /// The picture, or why there is none, once it has ended.
    fn look(&mut self, original: &Original) -> Option<Result<Vec<u8>, &'static str>> {
        let status = self.child.try_wait().ok()??;
        let log = std::fs::read(folder().join(Self::LOG)).unwrap_or_default();
        let log = String::from_utf8_lossy(&log);
        let made = std::fs::read(folder().join("made/00000001.jpg")).ok();
        // mpv goes on without a filter it could not make.
        if !status.success() || log.contains("Creating filter") {
            let why = log
                .lines()
                .rfind(|l| l.contains("failed") || l.contains("rror"));
            log::warn!("comparing: {status}, {}", why.unwrap_or("no reason given"));
            return Some(Err("failed"));
        }
        let made = made.filter(|jpeg| {
            jpeg_size(jpeg).is_some_and(|size| size != (original.width, original.height))
        });
        Some(made.ok_or("unchanged"))
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(None)) {
            return;
        }
        // With what makes the model ready, which would keep the graphics card busy for minutes.
        #[cfg(windows)]
        {
            let mut command = Command::new("taskkill");
            command.args(["/T", "/F", "/PID", &self.child.id().to_string()]);
            command.stdout(Stdio::null()).stderr(Stdio::null());
            hide(&mut command);
            let _ = command.status();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn hide(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// `vf` between a picture turned back into video as it was, and its result shaped like the picture.
fn filters(vf: &str, original: &Original) -> String {
    let Original {
        size: (across, down),
        width,
        height,
        ..
    } = original;
    // What the scripts take it for by its height.
    let matrix = if *height <= 576 { "bt601" } else { "bt709" };
    let mut all = format!(
        "lavfi=[scale={width}:{height}:out_color_matrix={matrix}:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p10le,setsar=1],{vf}"
    );
    if (*across, *down) != (*width, *height) {
        all += &format!(",lavfi=[scale=trunc(ih*{across}/{down}/2)*2:ih:flags=lanczos,setsar=1]");
    }
    all
}

#[derive(Default)]
pub struct Compare(Option<Running>);

struct Running {
    choice: Choice,
    /// What was on as it started, whose picture is taken then.
    now: Choice,
    taken: bool,
    /// An upscaler is on in the player.
    on: bool,
    /// The player shows the frame without one, as `original` has it.
    clean: bool,
    step: Step,
    since: Instant,
    original: Option<Original>,
}

impl Compare {
    pub fn running(&self) -> bool {
        self.0.is_some()
    }

    /// Whether `look` waits for a frame.
    pub fn waiting(&self) -> bool {
        (self.0.as_ref()).is_some_and(|r| !matches!(r.step, Step::Done))
    }

    /// `now` is what is on.
    pub fn start(&mut self, choice: Choice, now: Choice) -> Ask {
        let Some(running) = &mut self.0 else {
            let _ = std::fs::create_dir_all(folder());
            self.0 = Some(Running {
                choice,
                now,
                taken: false,
                on: true,
                clean: false,
                step: Step::Now,
                since: Instant::now(),
                original: None,
            });
            return Ask::Nothing;
        };
        running.choice = choice;
        // Else the frame that every one needs is still to come.
        if running.original.is_some() {
            running.to(Step::Original);
            if running.on {
                running.on = false;
                running.clean = false;
                return Ask::Off;
            }
        }
        Ask::Nothing
    }

    pub fn end(&mut self) {
        if self.0.take().is_none() {
            return;
        }
        let _ = std::fs::remove_dir_all(folder());
        if let Ok(mut images) = IMAGES.lock() {
            images.clear();
        }
    }

    /// mpv took a filter off that didn't work.
    pub fn filter_failed(&mut self, emit: &Emit) {
        if let Some(running) = &mut self.0
            && matches!(running.step, Step::Player { .. })
        {
            running.finish(emit, Err("failed"));
        }
    }

    /// Sends the frame once it is there. `filters` tells a preset's, and `large` that the video is
    /// more than an AI script can take.
    pub fn look(
        &mut self,
        mpv: &Mpv,
        emit: &Emit,
        filters: impl Fn(&str) -> String,
        large: bool,
    ) -> Ask {
        let Some(running) = &mut self.0 else {
            return Ask::Nothing;
        };
        match &mut running.step {
            Step::Now => running.look_now(mpv, emit),
            Step::Original => {
                if running.look_original(mpv, emit) {
                    return running.begin(mpv, emit, filters, large);
                }
                Ask::Nothing
            }
            Step::Player { .. } => {
                running.look_player(mpv, emit);
                Ask::Nothing
            }
            Step::Helper(helper) => {
                let made = running.original.and_then(|o| helper.look(&o));
                if let Some(made) = made {
                    running.finish(emit, made);
                } else if running.since.elapsed() > LONGEST {
                    running.finish(emit, Err("failed"));
                }
                Ask::Nothing
            }
            Step::Done => Ask::Nothing,
        }
    }
}

impl Drop for Compare {
    fn drop(&mut self) {
        self.end();
    }
}

fn number(mpv: &Mpv, name: &str) -> Option<u32> {
    let value = mpv.get_property(name, Kind::Double)?.as_f64()?;
    Some(value as u32)
}

fn text(mpv: &Mpv, name: &str) -> String {
    match mpv.get_property(name, Kind::String) {
        Some(Value::String(s)) => s,
        _ => String::new(),
    }
}

/// The video's own size.
fn video_size(mpv: &Mpv) -> (u32, u32) {
    let of = |name| number(mpv, name).unwrap_or(0);
    (of("video-params/w"), of("video-params/h"))
}

/// Pixels that aren't square are stretched one way in the picture.
fn same_size(shot: (u32, u32), video: (u32, u32)) -> bool {
    shot.0 == video.0 || shot.1 == video.1
}

impl Running {
    fn to(&mut self, step: Step) {
        self.step = step;
        self.since = Instant::now();
    }

    /// mpv draws the paused frame again after a change.
    fn drawn(&self, mpv: &Mpv) -> bool {
        self.since.elapsed() >= REDRAW
            && mpv.get_property("seeking", Kind::Flag) != Some(Value::Bool(true))
    }

    fn look_now(&mut self, mpv: &Mpv, emit: &Emit) -> Ask {
        if !self.drawn(mpv) {
            return Ask::Nothing;
        }
        let shot = Shot::take(mpv).filter(|s| !same_size(s.size, video_size(mpv)));
        // One only just put on may still be on its way.
        if shot.is_none() && self.since.elapsed() < RULES_WAIT && upscales(&text(mpv, "vf"), "") {
            return Ask::Nothing;
        }
        self.taken = shot.is_some() || self.now == Choice::Auto;
        if self.taken {
            let profile = self.now.name();
            send(emit, profile, shot.map(|s| s.jpeg).ok_or("unchanged"));
        }
        self.on = false;
        self.to(Step::Original);
        Ask::Off
    }

    fn look_original(&mut self, mpv: &Mpv, emit: &Emit) -> bool {
        if self.clean {
            return true;
        }
        let waited = self.since.elapsed();
        if !self.drawn(mpv) {
            return false;
        }
        let Some(shot) = Shot::take(mpv) else {
            if waited > ORIGINAL_WAIT {
                self.finish(emit, Err("failed"));
            }
            return false;
        };
        let (width, height) = video_size(mpv);
        if !same_size(shot.size, (width, height)) && waited < ORIGINAL_WAIT {
            return false;
        }
        let first = self.original.is_none();
        self.original = Some(Original {
            hash: shot.hash,
            size: shot.size,
            width,
            height,
        });
        self.clean = true;
        if first {
            let picture = folder().join(Helper::PICTURE);
            let taken = mpv.command(&["screenshot-to-file", &picture.to_string_lossy(), "video"]);
            if let Err(e) = taken {
                log::warn!("comparing: {e}");
            }
            emit(Outbound::PlayerComparison {
                profile: None,
                src: Some(keep(shot.jpeg)),
                problem: None,
            });
        }
        true
    }

    /// With the frame there, on to what was asked for.
    fn begin(
        &mut self,
        mpv: &Mpv,
        emit: &Emit,
        filters: impl Fn(&str) -> String,
        large: bool,
    ) -> Ask {
        if self.taken && self.choice == self.now {
            self.step = Step::Done;
            return Ask::Nothing;
        }
        let (Choice::Preset(name), Some(original)) = (&self.choice, &self.original) else {
            // The rules' picture can only be had where they were on.
            self.finish(emit, Err("unchanged"));
            return Ask::Nothing;
        };
        let vf = filters(name);
        if !vf.contains("vapoursynth") {
            self.on = true;
            self.clean = false;
            self.to(Step::Player { changed: None });
            return Ask::On(self.choice.clone());
        }
        if large {
            self.finish(emit, Err("large"));
            return Ask::Nothing;
        }
        match Helper::start(mpv.library(), &vf, original) {
            Ok(helper) => self.to(Step::Helper(helper)),
            Err(e) => {
                log::warn!("comparing: {e}");
                self.finish(emit, Err("failed"));
            }
        }
        Ask::Nothing
    }

    fn look_player(&mut self, mpv: &Mpv, emit: &Emit) {
        let (Some(original), Step::Player { changed }) = (self.original, &mut self.step) else {
            return;
        };
        let waited = self.since.elapsed();
        if waited > LONGEST || (waited > RULES_WAIT && !upscales(&text(mpv, "vf"), "")) {
            return self.finish(emit, Err("unchanged"));
        }
        let Some(shot) = Shot::take(mpv) else { return };
        if shot.size != original.size {
            return self.finish(emit, Ok(shot.jpeg));
        }
        match changed {
            _ if shot.hash == original.hash => *changed = None,
            Some((seen, at)) if *seen == shot.hash => {
                if at.elapsed() > SAME_SIZE_WAIT {
                    self.finish(emit, Ok(shot.jpeg));
                }
            }
            _ => *changed = Some((shot.hash, Instant::now())),
        }
    }

    fn finish(&mut self, emit: &Emit, made: Result<Vec<u8>, &'static str>) {
        log::info!(
            "compared profile={} after={}ms problem={}",
            self.choice.name(),
            self.since.elapsed().as_millis(),
            made.as_ref().err().unwrap_or(&"none")
        );
        self.step = Step::Done;
        send(emit, self.choice.name(), made);
    }
}

fn send(emit: &Emit, profile: &str, made: Result<Vec<u8>, &'static str>) {
    let problem = made.as_ref().err().copied();
    emit(Outbound::PlayerComparison {
        profile: Some(profile.into()),
        src: made.ok().map(keep),
        problem,
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_size() {
        let head = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc4, 0, 3, 9];
        let frame = [0xff, 0xc0, 0, 17, 8, 0x06, 0x54, 0x0b, 0x40, 3];
        assert_eq!(jpeg_size(&[&head[..], &frame].concat()), Some((2880, 1620)));
        assert_eq!(jpeg_size(&head), None);
        assert_eq!(jpeg_size(b""), None);
    }

    #[test]
    fn shapes_the_result_like_the_picture() {
        let mut original = Original {
            hash: 0,
            size: (1920, 1080),
            width: 1920,
            height: 1080,
        };
        let square = filters("@ai:vapoursynth=file=a.vpy", &original);
        assert!(square.ends_with(",@ai:vapoursynth=file=a.vpy") && square.contains("bt709"));
        (original.width, original.height, original.size) = (720, 576, (1024, 576));
        let dvd = filters("a", &original);
        assert!(dvd.starts_with("lavfi=[scale=720:576:out_color_matrix=bt601:"));
        assert!(dvd.contains("],a,lavfi=[scale=trunc(ih*1024/576/2)*2:ih:"));
        assert!(same_size((1024, 576), (720, 576)) && !same_size((2880, 1620), (1920, 1080)));
    }

    #[test]
    fn starts_from_what_is_on() {
        let preset = |name: &str| Choice::Preset(name.into());
        let mut compare = Compare::default();
        assert_eq!(compare.start(preset("a"), Choice::Auto), Ask::Nothing);
        assert!(compare.waiting());
        // Another before the frame is there only changes what comes after it.
        assert_eq!(compare.start(preset("b"), preset("off")), Ask::Nothing);
        let running = compare.0.as_mut().unwrap();
        assert!(matches!(running.step, Step::Now) && running.now == Choice::Auto);
        running.original = Some(Original {
            hash: 0,
            size: (2, 2),
            width: 2,
            height: 2,
        });
        // One on in the player comes off first.
        assert_eq!(compare.start(preset("a"), Choice::Auto), Ask::Off);
        assert_eq!(compare.start(preset("b"), Choice::Auto), Ask::Nothing);
        compare.end();
        assert!(!compare.running() && !compare.waiting());
    }

    #[test]
    fn keeps_the_newest() {
        let paths: Vec<_> = (0..KEPT as u8 + 1).map(|n| keep(vec![n])).collect();
        assert_eq!(image(&paths[0]), None);
        assert_eq!(image(&paths[1]), Some(vec![1]));
    }
}
