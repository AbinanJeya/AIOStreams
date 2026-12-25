//! Fork: runs an AI script in a process beside the player's.
//!
//! Making its model ready for a new picture size takes minutes, for which mpv answers nothing, and
//! then neither would the app.

use std::collections::HashSet;
use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::mpv::{Kind, Mpv};
use crate::tv_upscaling::{Job, accept};
use crate::upscalers::SPED_UP;

/// Set to the player's process id, for a script that then says `NOT_READY` where it would
/// otherwise make its model ready there. Processes started from it inherit it, but not the id.
pub const PLAYER: &str = "AIOSTREAMS_PLAYER";
/// In the error of such a script.
pub const NOT_READY: &str = "AIOSTREAMS_NOT_READY";
pub const LONGEST: Duration = Duration::from_secs(900);
/// Longest wait for the picture's size.
const SIZE_WAIT: Duration = Duration::from_secs(20);
pub const LOOK_EVERY: Duration = Duration::from_millis(500);

pub struct Aside {
    child: Child,
    log: PathBuf,
    /// It ends once this closes.
    _control: TcpStream,
}

impl Aside {
    /// Has mpv play `url` with only `options`, and write what it says to `log`. `gently` leaves
    /// the processor to the video that plays.
    pub fn start(
        library: &Path,
        url: String,
        options: Vec<(&str, String)>,
        log: PathBuf,
        gently: bool,
    ) -> Result<Self, String> {
        let text = |e: std::io::Error| e.to_string();
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(text)?;
        let base = ["config", "ytdl", "load-scripts"].map(|name| (name, "no".to_owned()));
        let job = Job {
            library: library.to_owned(),
            url,
            options: (base.into_iter().chain(options))
                .map(|(k, v)| (k.to_owned(), v))
                .collect(),
            control: listener.local_addr().map_err(text)?.port(),
        };
        let job = serde_json::to_vec(&job).map_err(|e| e.to_string())?;
        let mut command = Command::new(std::env::current_exe().map_err(text)?);
        command
            .arg("--upscale-worker")
            .env_remove(SPED_UP)
            .stdin(Stdio::piped())
            .stdout(std::fs::File::create(&log).map_err(text)?)
            .stderr(Stdio::null());
        quietly(&mut command, gently);
        let mut child = command.spawn().map_err(text)?;
        let told = (|| {
            let mut input = child.stdin.take().ok_or("no input")?;
            input.write_all(&job).map_err(text)?;
            drop(input);
            accept(&listener)
        })();
        match told {
            Ok(control) => Ok(Self {
                child,
                log,
                _control: control,
            }),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(e)
            }
        }
    }

    /// Whether the script did its work, once it has ended.
    pub fn ended(&mut self) -> Option<bool> {
        let status = self.child.try_wait().ok()??;
        let log = std::fs::read(&self.log).unwrap_or_default();
        let log = String::from_utf8_lossy(&log);
        // mpv goes on without a filter it could not make.
        let worked = status.success() && !log.contains("Creating filter");
        if !worked {
            let why = log
                .lines()
                .rfind(|l| l.contains("failed") || l.contains("rror"));
            log::warn!("AI script: {status}, {}", why.unwrap_or("no reason given"));
        }
        Some(worked)
    }
}

impl Drop for Aside {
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
            quietly(&mut command, false);
            let _ = command.status();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub(crate) fn quietly(command: &mut Command, gently: bool) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x4000;
        let priority = if gently {
            BELOW_NORMAL_PRIORITY_CLASS
        } else {
            0
        };
        command.creation_flags(CREATE_NO_WINDOW | priority);
    }
    #[cfg(not(windows))]
    let _ = (command, gently);
}

/// An AI script at a picture size.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Model {
    filter: String,
    width: u64,
    height: u64,
}

impl Model {
    /// What the player shows now.
    fn now(mpv: &Mpv) -> Option<Self> {
        let size = |name| Some(mpv.get_property(name, Kind::Double)?.as_f64()? as u64);
        Some(Self {
            filter: ai_filter(&filters(mpv)?)?,
            width: size("video-params/w")?,
            height: size("video-params/h")?,
        })
    }
}

fn filters(mpv: &Mpv) -> Option<String> {
    Some(mpv.get_property("vf", Kind::String)?.as_str()?.to_owned())
}

/// The AI script in mpv's `vf`, without its label. mpv writes values as `%<length>%<value>` there,
/// which may have commas of their own.
fn ai_filter(filters: &str) -> Option<String> {
    let mut rest = filters;
    while !rest.is_empty() {
        let mut end = 0;
        while let Some(c) = rest[end..].chars().next().filter(|c| *c != ',') {
            end += match c {
                '%' => rest[end + 1..]
                    .split_once('%')
                    .and_then(|(length, _)| Some(2 + length.len() + length.parse::<usize>().ok()?))
                    .unwrap_or(1),
                _ => c.len_utf8(),
            };
            if !rest.is_char_boundary(end) {
                return None;
            }
        }
        let filter = &rest[..end];
        let filter = (filter.strip_prefix('@'))
            .and_then(|f| f.split_once(':'))
            .map_or(filter, |(_, f)| f);
        if filter.starts_with("vapoursynth=") {
            return Some(filter.to_owned());
        }
        rest = rest[end..].strip_prefix(',').unwrap_or("");
    }
    None
}

/// Makes a model ready while the video plays on without it.
#[derive(Default)]
pub struct Preparing {
    running: Option<(Aside, Model, Instant)>,
    /// Asked for before mpv knew the picture's size, and when.
    asked: Option<Instant>,
    /// Not tried again.
    tried: HashSet<Model>,
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// The player's filters were put on again, now with the model.
    On,
    /// Ready, but for what no longer plays.
    Unused,
    Failed,
}

impl Preparing {
    /// Whether `look` waits for something.
    pub fn running(&self) -> bool {
        self.running.is_some() || self.asked.is_some()
    }

    /// The player's script was not ready. False where it can't be made so.
    pub fn start(&mut self, mpv: &Mpv) -> bool {
        let Some(model) = Model::now(mpv) else {
            // The first frame fails before mpv has its size.
            return self.asked.get_or_insert_with(Instant::now).elapsed() < SIZE_WAIT;
        };
        self.asked = None;
        if (self.running.as_ref()).is_some_and(|(_, now, _)| *now == model) {
            return true;
        }
        if !self.tried.insert(model.clone()) {
            return false;
        }
        // One at a time, for what plays; the other is started over where it is needed again.
        if let Some((_, other, _)) = self.running.take() {
            self.tried.remove(&other);
        }
        let (width, height) = (model.width, model.height);
        let options = vec![
            ("vo", "null".into()),
            ("frames", "1".into()),
            ("vf", model.filter.clone()),
        ];
        let url = format!("av://lavfi:testsrc2=size={width}x{height}:rate=24:duration=1");
        let log = std::env::temp_dir().join(format!("aiostreams-ready-{}.log", std::process::id()));
        match Aside::start(mpv.library(), url, options, log, true) {
            Ok(aside) => {
                log::info!("making an AI model ready for {width}x{height}");
                self.running = Some((aside, model, Instant::now()));
                true
            }
            Err(e) => {
                log::warn!("making an AI model ready: {e}");
                false
            }
        }
    }

    pub fn look(&mut self, mpv: &Mpv) -> Option<Outcome> {
        if self.asked.is_some() && !self.start(mpv) {
            self.asked = None;
            return Some(Outcome::Failed);
        }
        let (aside, model, since) = self.running.as_mut()?;
        let worked = match aside.ended() {
            Some(worked) => worked,
            None if since.elapsed() > LONGEST => false,
            None => return None,
        };
        log::info!(
            "AI model ready={worked} for {}x{} after {}s",
            model.width,
            model.height,
            since.elapsed().as_secs()
        );
        let model = model.clone();
        self.running = None;
        if Model::now(mpv).as_ref() != Some(&model) {
            return Some(Outcome::Unused);
        }
        if !worked {
            return Some(Outcome::Failed);
        }
        Some(match again(mpv) {
            Ok(()) => Outcome::On,
            Err(e) => {
                log::warn!("mpv upscaler: {e}");
                Outcome::Failed
            }
        })
    }
}

impl Drop for Preparing {
    fn drop(&mut self) {
        let log = self.running.take().map(|(aside, ..)| aside.log.clone());
        if let Some(log) = log {
            let _ = std::fs::remove_file(log);
        }
    }
}

/// mpv keeps a filter that stopped, and leaves alone one that is set to what it was.
fn again(mpv: &Mpv) -> Result<(), String> {
    let filters = filters(mpv).ok_or("no filters")?;
    mpv.set_property("vf", "")?;
    mpv.set_property("vf", &filters)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_ai_script() {
        let ai = "vapoursynth=file=%13%C:/a, b/c.vpy:buffered-frames=8";
        assert_eq!(ai_filter(ai).as_deref(), Some(ai));
        let all = format!("@x:lavfi=graph=%5%a,b,c,@ai:{ai},d3d11vpp=scale=2");
        assert_eq!(ai_filter(&all).as_deref(), Some(ai));
        for none in ["", "@vsr:d3d11vpp=scale=2", "lavfi=graph=%99%vapoursynth="] {
            assert_eq!(ai_filter(none), None, "{none}");
        }
    }
}
