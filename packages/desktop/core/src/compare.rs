//! Fork: the player's Compare, which takes the paused frame with an upscaler and without.

use std::collections::VecDeque;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::bridge::Outbound;
use crate::mpv::{Kind, Mpv};
use crate::player::Emit;
use crate::upscalers::{Choice, Upscalers, upscales};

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
const LONGEST: Duration = Duration::from_secs(600);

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

struct Shot {
    jpeg: Vec<u8>,
    size: (u32, u32),
    hash: u64,
}

impl Shot {
    /// The frame on screen as its filters left it, without subtitles.
    fn take(mpv: &Mpv) -> Option<Self> {
        let file: PathBuf =
            std::env::temp_dir().join(format!("aiostreams-compare-{}.jpg", std::process::id()));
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

enum Step {
    /// Waiting for the frame without an upscaler, which each one starts from: only then does
    /// another picture mean that the new one is up.
    Original,
    Upscaled {
        /// A changed picture of the same size, and since when.
        changed: Option<(u64, Instant)>,
    },
    Done,
}

#[derive(Default)]
pub struct Compare(Option<Running>);

struct Running {
    choice: Choice,
    step: Step,
    since: Instant,
    original: Option<Original>,
}

#[derive(Clone, Copy)]
struct Original {
    hash: u64,
    size: (u32, u32),
    /// The video's own, which differs from the picture's where its pixels aren't square.
    width: u32,
}

impl Compare {
    pub fn running(&self) -> bool {
        self.0.is_some()
    }

    /// Whether `look` waits for a frame.
    pub fn waiting(&self) -> bool {
        (self.0.as_ref()).is_some_and(|r| !matches!(r.step, Step::Done))
    }

    /// The caller has put the upscaler off.
    pub fn start(&mut self, choice: Choice) {
        self.0 = Some(Running {
            choice,
            step: Step::Original,
            since: Instant::now(),
            original: self.0.take().and_then(|r| r.original),
        });
    }

    pub fn end(&mut self) {
        self.0 = None;
        if let Ok(mut images) = IMAGES.lock() {
            images.clear();
        }
    }

    /// mpv took a filter off that didn't work.
    pub fn filter_failed(&mut self, emit: &Emit) {
        if let Some(running) = &mut self.0
            && matches!(running.step, Step::Upscaled { .. })
        {
            running.finish(emit, None, Some("failed"));
        }
    }

    /// Sends the frame once it is there. True asks for the upscaler to be put on.
    pub fn look(&mut self, mpv: &Mpv, emit: &Emit) -> bool {
        let Some(running) = &mut self.0 else {
            return false;
        };
        match running.step {
            Step::Original => running.look_original(mpv, emit),
            Step::Upscaled { .. } => {
                running.look_upscaled(mpv, emit);
                false
            }
            Step::Done => false,
        }
    }

    /// The upscaler asked for is on.
    pub fn applied(&mut self) {
        if let Some(running) = &mut self.0 {
            running.step = Step::Upscaled { changed: None };
            running.since = Instant::now();
        }
    }

    pub fn choice(&self) -> Option<Choice> {
        self.0.as_ref().map(|r| r.choice.clone())
    }
}

fn number(mpv: &Mpv, name: &str) -> Option<u32> {
    let value = mpv.get_property(name, Kind::Double)?.as_f64()?;
    Some(value as u32)
}

impl Running {
    fn look_original(&mut self, mpv: &Mpv, emit: &Emit) -> bool {
        let waited = self.since.elapsed();
        if waited < REDRAW || mpv.get_property("seeking", Kind::Flag) == Some(Value::Bool(true)) {
            return false;
        }
        let Some(shot) = Shot::take(mpv) else {
            if waited > ORIGINAL_WAIT {
                self.finish(emit, None, Some("failed"));
            }
            return false;
        };
        let of = |name| number(mpv, name).unwrap_or(0);
        let (width, height) = (of("video-params/w"), of("video-params/h"));
        // Pixels that aren't square are stretched one way in the picture.
        let up = shot.size.0 == width || shot.size.1 == height;
        if !up && waited < ORIGINAL_WAIT {
            return false;
        }
        let first = self.original.is_none();
        self.original = Some(Original {
            hash: shot.hash,
            size: shot.size,
            width,
        });
        if first {
            emit(Outbound::PlayerComparison {
                profile: None,
                src: Some(keep(shot.jpeg)),
                problem: None,
            });
        }
        true
    }

    fn look_upscaled(&mut self, mpv: &Mpv, emit: &Emit) {
        let (Some(original), Step::Upscaled { changed }) = (self.original, &mut self.step) else {
            return;
        };
        let waited = self.since.elapsed();
        let filters = match mpv.get_property("vf", Kind::String) {
            Some(Value::String(s)) => s,
            _ => String::new(),
        };
        if waited > LONGEST || (waited > RULES_WAIT && !upscales(&filters, "")) {
            return self.finish(emit, None, Some("unchanged"));
        }
        let resized = number(mpv, "video-out-params/w").is_some_and(|w| w != original.width);
        // An AI filter's frame can be long in coming, with one that isn't its own before it.
        if !resized && filters.contains("vapoursynth") {
            return;
        }
        let Some(shot) = Shot::take(mpv) else { return };
        if shot.size != original.size {
            return self.finish(emit, Some(shot.jpeg), None);
        }
        match changed {
            _ if shot.hash == original.hash => *changed = None,
            Some((seen, at)) if *seen == shot.hash => {
                if at.elapsed() > SAME_SIZE_WAIT {
                    self.finish(emit, Some(shot.jpeg), None);
                }
            }
            _ => *changed = Some((shot.hash, Instant::now())),
        }
    }

    fn finish(&mut self, emit: &Emit, jpeg: Option<Vec<u8>>, problem: Option<&'static str>) {
        let profile = match &self.choice {
            Choice::Auto => "auto",
            Choice::Preset(name) => name,
        };
        log::info!(
            "compared profile={profile} after={}ms problem={}",
            self.since.elapsed().as_millis(),
            problem.unwrap_or("none")
        );
        self.step = Step::Done;
        emit(Outbound::PlayerComparison {
            profile: Some(profile.into()),
            src: jpeg.map(keep),
            problem,
        });
    }
}

/// Puts the upscaler off, then waits for the frame without one.
pub fn begin(
    compare: &mut Compare,
    upscalers: &mut Upscalers,
    choice: Choice,
) -> Result<(), String> {
    upscalers.check(&choice)?;
    if !compare.running() {
        upscalers.hold();
    }
    upscalers.show(None);
    compare.start(choice);
    Ok(())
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
    fn keeps_the_newest() {
        let paths: Vec<_> = (0..KEPT as u8 + 1).map(|n| keep(vec![n])).collect();
        assert_eq!(image(&paths[0]), None);
        assert_eq!(image(&paths[1]), Some(vec![1]));
        Compare::default().end();
        assert_eq!(image(&paths[1]), None);
    }
}
