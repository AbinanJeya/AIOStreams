//! Fork: brings the AI upscalers to a computer that has none: fetches what they run on from its
//! makers, and writes the mpv profiles and scripts that use it.
//!
//! Only for Windows on x64 with an NVIDIA RTX card. An mpv.conf with upscalers of its own is left
//! to them.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use sevenz_rust2::{Archive, BlockDecoder, Password};
use sha2::{Digest, Sha256};

use crate::aside::quietly;
use crate::bridge::Outbound;

/// The folder what was fetched is in. Another set takes another, as Windows keeps a file that is
/// in use.
const VERSION: &str = "1";
/// Written last, so a folder without it is unfinished.
const DONE: &str = "installed";
/// Holds the switch in the settings, where it was turned off.
const DECLINED: &str = "declined";
/// What the engine takes unpacked, and some room for what it makes and for the user.
const UNPACKED: u64 = 3 << 30;
const ROOM: u64 = 3 << 30;
/// One request fetches this much, as nothing else bounds a read that stalls.
const STEP: u64 = 32 << 20;
const STEP_LIMIT: Duration = Duration::from_secs(600);
const LOOK_EVERY: Duration = Duration::from_millis(500);
const RETRY_AFTER: [u64; 4] = [2, 10, 30, 60];
/// Nothing is built ahead until no video has played for this long.
const SETTLED: Duration = Duration::from_secs(30);
/// The graphics card has to be free this many times in a row, as a game has quiet moments too.
const CARD_FREE: u32 = 3;
const CARD_EVERY: Duration = Duration::from_secs(5);

/// A stretch of a published file.
struct Piece {
    /// What it is kept as while the rest arrives.
    file: &'static str,
    url: &'static str,
    from: u64,
    len: u64,
    sha256: &'static str,
}

const fn piece(
    file: &'static str,
    url: &'static str,
    from: u64,
    len: u64,
    sha256: &'static str,
) -> Piece {
    Piece {
        file,
        url,
        from,
        len,
        sha256,
    }
}

const ENGINE_1: &str = "https://github.com/AmusementClub/vs-mlrt/releases/download/v15.16/vsmlrt-windows-x64-tensorrt.v15.16.7z.001";
const ENGINE_2: &str = "https://github.com/AmusementClub/vs-mlrt/releases/download/v15.16/vsmlrt-windows-x64-tensorrt.v15.16.7z.002";
const ANIME: &str = "https://github.com/the-database/mpv-upscale-2x_animejanai/releases/download/3.13.0/mpv-upscale-2x_animejanai-overlay-3.13.0.7z";

/// The engine's first volume, and where in it the models it comes with end. They are a third of
/// the download, and none is used here.
const ENGINE_1_SIZE: u64 = 2_147_483_647;
const ENGINE_FROM: u64 = 852_766_683;
/// The archive with the anime models, whose other half is a player.
const ANIME_SIZE: u64 = 126_390_087;

const PIECES: [Piece; 9] = [
    piece(
        "python.zip",
        "https://www.python.org/ftp/python/3.14.0/python-3.14.0-embed-amd64.zip",
        0,
        11_994_671,
        "8d4d3590c10449d78aa4375f534e6d5f3027d67fdc362dd1a882279db6f90fdf",
    ),
    piece(
        "vapoursynth.whl",
        "https://files.pythonhosted.org/packages/bc/e4/e551a29871be0e2f0378232e7f347b944b632fa23a42c056cfec53485f95/vapoursynth-79-cp312-abi3-win_amd64.whl",
        0,
        15_157_546,
        "643d9708df7e98807a66d4e8804e2e9a1380af22bea2873387d8af103e69aa5b",
    ),
    piece(
        "vsmlrt.7z",
        "https://github.com/AmusementClub/vs-mlrt/releases/download/v15.16/scripts.v15.16.7z",
        0,
        17_732,
        "d07dae0a00cb8dbf4f00358f640f630ff5d933de44d27050e7acce4f31cc3560",
    ),
    piece(
        "2xLiveActionV1_SPAN_490000.onnx",
        "https://raw.githubusercontent.com/jcj83429/upscaling/9c785a8c63ee33742797e4ee354dbcf505fc7e1d/2xLiveActionV1_SPAN/2xLiveActionV1_SPAN_490000.onnx",
        0,
        1_654_748,
        "bfa72f3c6347076aed140d0836cee30c27ea434c047beeaf9466469483836ecc",
    ),
    piece(
        "2xLiveActionHeavy_ESRGAN_lite_f16.onnx",
        "https://raw.githubusercontent.com/jcj83429/upscaling/9c785a8c63ee33742797e4ee354dbcf505fc7e1d/2xLiveActionHeavy_ESRGAN_lite/2xLiveActionHeavy_ESRGAN_lite_f16.onnx",
        0,
        10_160_756,
        "3184b023f0892f0d4441f02a1376d8308f36223fc0ea829e201db0fe3aa20fd6",
    ),
    piece(
        "anime.7z.head",
        ANIME,
        0,
        11_258_446,
        "5a3e661ace9dd07d1d341dc510394175ab78fade4cfc3887bc8645501e044266",
    ),
    piece(
        "anime.7z.tail",
        ANIME,
        126_378_993,
        11_094,
        "371decd37fb964f9aaf8c67646cc74573c7efc23878b3b8f9aaa337b18c7dd0e",
    ),
    piece(
        "engine.7z.001",
        ENGINE_1,
        ENGINE_FROM,
        ENGINE_1_SIZE - ENGINE_FROM,
        "7a276020c7af911a7703956cb1f4f985e8ac5c5da416ac91525084a785484793",
    ),
    piece(
        "engine.7z.002",
        ENGINE_2,
        0,
        528_530_525,
        "387b295726bd159f5b4965d0ee8d55bb377f1d8a2add7f623324c60cece44a16",
    ),
];

/// How the engine's archive starts, which says where its list of files is.
const ENGINE_START: [u8; 32] = [
    0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04, 0x2e, 0x98, 0x48, 0x96, 0x16, 0xbc, 0x80, 0x9f,
    0x00, 0x00, 0x00, 0x00, 0x26, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0b, 0x62, 0x9f, 0x84,
];

/// Written beside what is fetched, at every start, so an update of the app updates them.
const FILES: [(&str, &str); 10] = [
    ("anime.vpy", include_str!("ai_upscalers/anime.vpy")),
    (
        "movies-dvd.vpy",
        include_str!("ai_upscalers/movies-dvd.vpy"),
    ),
    ("movies-hd.vpy", include_str!("ai_upscalers/movies-hd.vpy")),
    (
        "aiostreams_ai.py",
        include_str!("ai_upscalers/aiostreams_ai.py"),
    ),
    (
        "aiostreams_speed.py",
        include_str!("ai_upscalers/aiostreams_speed.py"),
    ),
    (PREPARE, include_str!("ai_upscalers/prepare.py")),
    (
        "SSimDownscaler.glsl",
        include_str!("ai_upscalers/SSimDownscaler.glsl"),
    ),
    (PICTURE, include_str!("ai_upscalers/picture.conf")),
    (RTX, include_str!("ai_upscalers/rtx.conf")),
    (AI, include_str!("ai_upscalers/ai.conf")),
];
const PICTURE: &str = "picture.conf";
const RTX: &str = "rtx.conf";
const AI: &str = "ai.conf";
const PREPARE: &str = "prepare.py";

/// Whether an mpv.conf brings upscalers, or runs scripts, of its own.
pub fn has_own(mpv_conf: &str) -> bool {
    (mpv_conf.lines().map(str::trim))
        .any(|l| !l.starts_with('#') && (l.starts_with("[upscaler-") || l.contains("vapoursynth")))
}

/// Where the AI upscalers are, or go.
#[derive(Clone)]
pub struct Place {
    root: PathBuf,
}

impl Place {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    fn dir(&self) -> PathBuf {
        self.root.join(VERSION)
    }

    pub fn installed(&self) -> bool {
        self.dir().join(DONE).is_file()
    }

    pub fn declined(&self) -> bool {
        self.root.join(DECLINED).is_file()
    }

    fn decline(&self, declined: bool) -> io::Result<()> {
        let file = self.root.join(DECLINED);
        if declined {
            fs::create_dir_all(&self.root)?;
            fs::write(file, "")
        } else if file.exists() {
            fs::remove_file(file)
        } else {
            Ok(())
        }
    }

    /// What libmpv finds VapourSynth by.
    pub fn vsscript(&self) -> PathBuf {
        self.dir()
            .join("python/Lib/site-packages/vapoursynth/vsscript.dll")
    }

    /// Writes the scripts and profiles, and names the ones for mpv to read. `rtx_draws` is whether
    /// the video is drawn by the RTX card, as on a laptop another one may.
    pub fn profiles(&self, rtx_draws: bool) -> io::Result<Vec<PathBuf>> {
        let dir = self.dir();
        fs::create_dir_all(&dir)?;
        let shown = dir.to_string_lossy().replace('\\', "/");
        for (name, text) in FILES {
            let text = text.replace("__DIR__", &shown);
            let file = dir.join(name);
            if fs::read_to_string(&file).ok().as_deref() != Some(&text) {
                fs::write(file, text)?;
            }
        }
        let mut read = vec![dir.join(PICTURE)];
        if rtx_draws {
            read.push(dir.join(RTX));
        }
        if self.installed() {
            read.push(self.ai_profiles());
        }
        Ok(read)
    }

    pub fn ai_profiles(&self) -> PathBuf {
        self.dir().join(AI)
    }

    /// Those that run on another computer's behalf, as mpv.conf has them.
    pub fn ai_conf(&self) -> Option<String> {
        self.installed()
            .then(|| fs::read_to_string(self.ai_profiles()).ok())
            .flatten()
    }

    /// Leaves nothing behind.
    pub fn remove(&self) {
        let _ = fs::remove_dir_all(&self.root);
    }

    fn download(&self) -> PathBuf {
        self.root.join("download")
    }

    /// Of `PIECES`, in bytes.
    fn have(&self) -> u64 {
        (PIECES.iter())
            .map(|p| size(&self.download().join(p.file)).min(p.len))
            .sum()
    }
}

fn size(file: &Path) -> u64 {
    fs::metadata(file).map_or(0, |m| m.len())
}

fn total() -> u64 {
    PIECES.iter().map(|p| p.len).sum()
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum State {
    /// Turned off in the settings.
    Off,
    Downloading,
    /// Until the video ends.
    Paused,
    Installing,
    Ready,
    /// Tried again by itself.
    Offline,
    /// Until asked, on a connection that is paid for by use.
    Metered,
    NoSpace,
    Failed,
}

impl State {
    fn name(self) -> &'static str {
        match self {
            State::Off => "off",
            State::Downloading => "downloading",
            State::Paused => "paused",
            State::Installing => "installing",
            State::Ready => "ready",
            State::Offline => "offline",
            State::Metered => "metered",
            State::NoSpace => "no-space",
            State::Failed => "failed",
        }
    }
}

pub struct Conditions {
    /// Bytes free on the drive a folder is on.
    pub free: fn(&Path) -> Option<u64>,
    pub metered: fn() -> bool,
    /// Whether nothing else, such as a game, keeps the graphics card busy.
    pub card_free: fn() -> bool,
}

type Emit = Arc<dyn Fn(Outbound) + Send + Sync>;

struct Shared {
    place: Place,
    conditions: Conditions,
    emit: Emit,
    /// Gets the profiles once they can be used.
    ready: Box<dyn Fn(PathBuf) + Send + Sync>,
    state: Mutex<State>,
    done: Mutex<u64>,
    /// How many picture sizes are built, of how many, while some are missing.
    sizes: Mutex<Option<(u64, u64)>>,
    wanted: AtomicBool,
    running: AtomicBool,
    /// Goes ahead on a metered connection.
    asked: AtomicBool,
    playing: &'static AtomicBool,
}

/// Fetches and unpacks them in the background, and says how far it is.
#[derive(Clone)]
pub struct Setup(Arc<Shared>);

enum Stop {
    Unwanted,
    State(State),
}

impl From<io::Error> for Stop {
    fn from(e: io::Error) -> Self {
        log::warn!("AI upscalers: {e}");
        Stop::State(match e.kind() {
            io::ErrorKind::StorageFull => State::NoSpace,
            _ => State::Failed,
        })
    }
}

impl Setup {
    /// `playing` is whether a video plays, which the download would take the connection from.
    pub fn new(
        place: Place,
        conditions: Conditions,
        playing: &'static AtomicBool,
        emit: Emit,
        ready: impl Fn(PathBuf) + Send + Sync + 'static,
    ) -> Self {
        let state = if place.installed() {
            State::Ready
        } else {
            State::Off
        };
        let wanted = !place.declined();
        Self(Arc::new(Shared {
            done: Mutex::new(place.have()),
            place,
            conditions,
            emit,
            ready: Box::new(ready),
            state: Mutex::new(state),
            sizes: Mutex::new(None),
            wanted: AtomicBool::new(wanted),
            running: AtomicBool::new(false),
            asked: AtomicBool::new(false),
            playing,
        }))
    }

    /// At the app's start: goes on by itself unless it was turned off.
    pub fn begin(&self) {
        if !self.0.wanted.load(Ordering::SeqCst) {
            return;
        }
        if self.0.now() == State::Ready {
            let shared = self.0.clone();
            std::thread::spawn(move || shared.build_ahead());
        } else {
            self.run();
        }
    }

    /// Starts or stops it as asked, then says how it stands.
    pub fn answer(&self, on: Option<bool>) {
        if let Some(on) = on {
            self.0.wanted.store(on, Ordering::SeqCst);
            self.0.asked.store(on, Ordering::SeqCst);
            if let Err(e) = self.0.place.decline(!on) {
                log::warn!("AI upscalers: {e}");
            }
            if on {
                self.run();
            }
        }
        self.0.report();
    }

    fn run(&self) {
        let shared = self.0.clone();
        if shared.now() == State::Ready || shared.running.swap(true, Ordering::SeqCst) {
            return;
        }
        let spawned = std::thread::Builder::new()
            .name("ai-upscalers".into())
            .spawn(move || {
                loop {
                    let end = match shared.set_up() {
                        Ok(()) => State::Ready,
                        Err(Stop::Unwanted) => State::Off,
                        Err(Stop::State(state)) => state,
                    };
                    // Turned on again while it was stopping.
                    if end == State::Off && shared.wanted.load(Ordering::SeqCst) {
                        continue;
                    }
                    shared.running.store(false, Ordering::SeqCst);
                    if end == State::Ready {
                        // None yet, and how many there are to be is said later.
                        shared.show_sizes(Some((0, 0)));
                    }
                    shared.show(end);
                    log::info!("AI upscalers: {}", end.name());
                    if end == State::Ready {
                        (shared.ready)(shared.place.ai_profiles());
                        shared.build_ahead();
                    }
                    return;
                }
            });
        if let Err(e) = spawned {
            log::warn!("AI upscalers: {e}");
            self.0.running.store(false, Ordering::SeqCst);
        }
    }
}

impl Shared {
    fn now(&self) -> State {
        self.state.lock().map_or(State::Failed, |s| *s)
    }

    fn show(&self, state: State) {
        if let Ok(mut now) = self.state.lock() {
            *now = state;
        }
        self.report();
    }

    fn show_sizes(&self, sizes: Option<(u64, u64)>) {
        if let Ok(mut now) = self.sizes.lock() {
            *now = sizes;
        }
    }

    fn report(&self) {
        let sizes = self.sizes.lock().map_or(None, |s| *s);
        if let Some((done, total)) = sizes.filter(|_| self.now() == State::Ready) {
            return (self.emit)(Outbound::AiUpscalers {
                state: "building",
                done,
                total,
            });
        }
        (self.emit)(Outbound::AiUpscalers {
            state: self.now().name(),
            done: self.done.lock().map_or(0, |d| *d),
            total: total(),
        });
    }

    /// Builds what the usual picture sizes need, so that a video need not wait minutes for it.
    fn build_ahead(&self) {
        if let Err(e) = self.try_build_ahead() {
            log::warn!("AI upscalers: building ahead: {e}");
        }
        self.show_sizes(None);
        self.report();
    }

    fn try_build_ahead(&self) -> io::Result<()> {
        let dir = self.place.dir();
        let mut command = Command::new(dir.join("python/python.exe"));
        command
            .arg(dir.join(PREPARE))
            .current_dir(&dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        quietly(&mut command, true);
        let mut child = command.spawn()?;
        // It ends once this closes, also where the app does.
        let mut input = child.stdin.take().ok_or(io::ErrorKind::BrokenPipe)?;
        let output = child.stdout.take().ok_or(io::ErrorKind::BrokenPipe)?;
        let (said, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                let _ = said.send(line);
            }
        });
        let (mut asks, mut builds) = (false, false);
        let mut played = Instant::now();
        let mut look_at = played;
        let mut free = 0;
        while self.wanted.load(Ordering::SeqCst) {
            match lines.recv_timeout(LOOK_EVERY) {
                Ok(line) if line == "next" => (asks, builds) = (true, false),
                Ok(line) => match sizes(&line) {
                    Some(sizes) => {
                        self.show_sizes(Some(sizes));
                        self.report();
                    }
                    None => log::info!("AI upscalers: {line}"),
                },
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            let now = Instant::now();
            if self.playing.load(Ordering::SeqCst) {
                played = now;
                if std::mem::take(&mut builds) {
                    input.write_all(b"stop\n")?;
                }
            } else if asks && now >= look_at && played.elapsed() > SETTLED {
                look_at = now + CARD_EVERY;
                free = if (self.conditions.card_free)() {
                    free + 1
                } else {
                    0
                };
                if free >= CARD_FREE {
                    free = 0;
                    log::info!("AI upscalers: building one ahead");
                    input.write_all(b"go\n")?;
                    (asks, builds) = (false, true);
                }
            }
        }
        drop(input);
        let status = child.wait()?;
        log::info!("AI upscalers: built ahead, {status}");
        Ok(())
    }

    fn set_up(&self) -> Result<(), Stop> {
        let place = &self.place;
        let folder = place.download();
        fs::create_dir_all(&folder)?;
        let needed = total() - place.have() + UNPACKED + ROOM;
        if (self.conditions.free)(&place.root).is_some_and(|free| free < needed) {
            return Err(Stop::State(State::NoSpace));
        }
        if (self.conditions.metered)() && !self.asked.load(Ordering::SeqCst) {
            return Err(Stop::State(State::Metered));
        }
        log::info!("AI upscalers: {} of {} bytes", place.have(), total());
        self.show(State::Downloading);
        for piece in &PIECES {
            self.fetch(piece, &folder.join(piece.file))?;
        }
        self.show(State::Installing);
        let dir = place.dir();
        unpack(&folder, &dir)?;
        fs::write(dir.join(DONE), "")?;
        let _ = fs::remove_dir_all(&folder);
        Ok(())
    }

    /// Resumes what is there of it, for as long as that takes.
    fn fetch(&self, piece: &Piece, file: &Path) -> Result<(), Stop> {
        let mut wrong = false;
        loop {
            let mut failures = 0;
            while size(file) < piece.len {
                self.wait()?;
                let before = size(file);
                let Err(e) = self.step(piece, file, before) else {
                    failures = 0;
                    continue;
                };
                if !self.wanted.load(Ordering::SeqCst) {
                    return Err(Stop::Unwanted);
                }
                if e.kind() == io::ErrorKind::StorageFull {
                    return Err(e.into());
                }
                if size(file) > before {
                    failures = 0;
                }
                log::warn!("AI upscalers: {}: {e}", piece.file);
                self.show(State::Offline);
                let seconds = RETRY_AFTER[failures.min(RETRY_AFTER.len() - 1)];
                failures += 1;
                for _ in 0..seconds * 2 {
                    if !self.wanted.load(Ordering::SeqCst) {
                        return Err(Stop::Unwanted);
                    }
                    std::thread::sleep(LOOK_EVERY);
                }
            }
            if hash(file)? == piece.sha256 {
                return Ok(());
            }
            log::warn!("AI upscalers: {} is not what was published", piece.file);
            fs::remove_file(file)?;
            self.count();
            if wrong {
                return Err(Stop::State(State::Failed));
            }
            wrong = true;
        }
    }

    /// While a video plays.
    fn wait(&self) -> Result<(), Stop> {
        loop {
            if !self.wanted.load(Ordering::SeqCst) {
                return Err(Stop::Unwanted);
            }
            let state = if self.playing.load(Ordering::SeqCst) {
                State::Paused
            } else {
                State::Downloading
            };
            if self.now() != state {
                self.show(state);
            }
            if state == State::Downloading {
                return Ok(());
            }
            std::thread::sleep(LOOK_EVERY);
        }
    }

    fn step(&self, piece: &Piece, file: &Path, have: u64) -> io::Result<()> {
        let end = (have + STEP).min(piece.len);
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(STEP_LIMIT))
            .timeout_connect(Some(Duration::from_secs(20)))
            .build()
            .into();
        let range = format!("bytes={}-{}", piece.from + have, piece.from + end - 1);
        let response = (agent.get(piece.url).header("Range", &range))
            .call()
            .map_err(io::Error::other)?;
        // The whole file, from a server that takes no ranges.
        if response.status() != 206 && (piece.from + have > 0) {
            return Err(io::Error::other("the server sent another part"));
        }
        let mut body = response.into_body().into_reader().take(end - have);
        let mut out = OpenOptions::new().create(true).append(true).open(file)?;
        let mut buffer = vec![0; 256 << 10];
        let mut told = Instant::now();
        loop {
            let n = body.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            out.write_all(&buffer[..n])?;
            if told.elapsed() > LOOK_EVERY {
                told = Instant::now();
                self.count();
                self.report();
                // The rest of this step is asked for again.
                if self.playing.load(Ordering::SeqCst) || !self.wanted.load(Ordering::SeqCst) {
                    return Ok(());
                }
            }
        }
        self.count();
        if size(file) < end {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        Ok(())
    }

    fn count(&self) {
        if let Ok(mut done) = self.done.lock() {
            *done = self.place.have();
        }
    }
}

/// How far `prepare.py` says it is.
fn sizes(line: &str) -> Option<(u64, u64)> {
    let (done, all) = line.strip_prefix("sizes ")?.split_once(' ')?;
    Some((done.parse().ok()?, all.parse().ok()?))
}

fn hash(file: &Path) -> io::Result<String> {
    let mut sha = Sha256::new();
    let mut file = File::open(file)?;
    let mut buffer = vec![0; 1 << 20];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        sha.update(&buffer[..n]);
    }
    Ok(sha.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// An archive of which only some stretches were fetched. The others must not be read.
struct Stretches {
    parts: Vec<(u64, u64, Box<dyn ReadSeek>)>,
    size: u64,
    at: u64,
}

trait ReadSeek: Read + Seek {}
impl<T: Read + Seek> ReadSeek for T {}

impl Stretches {
    fn new(size: u64) -> Self {
        Self {
            parts: Vec::new(),
            size,
            at: 0,
        }
    }

    fn with(mut self, from: u64, mut part: impl Read + Seek + 'static) -> io::Result<Self> {
        let len = part.seek(SeekFrom::End(0))?;
        self.parts.push((from, len, Box::new(part)));
        Ok(self)
    }
}

impl Read for Stretches {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if self.at >= self.size || buffer.is_empty() {
            return Ok(0);
        }
        let at = self.at;
        let Some((from, len, part)) =
            (self.parts.iter_mut()).find(|(from, len, _)| (*from..from + len).contains(&at))
        else {
            return Err(io::Error::other("this part was not fetched"));
        };
        let most = buffer.len().min((*from + *len - at) as usize);
        part.seek(SeekFrom::Start(at - *from))?;
        let n = part.read(&mut buffer[..most])?;
        self.at += n as u64;
        Ok(n)
    }
}

impl Seek for Stretches {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let at = match to {
            SeekFrom::Start(at) => Some(at),
            SeekFrom::Current(by) => self.at.checked_add_signed(by),
            SeekFrom::End(by) => self.size.checked_add_signed(by),
        };
        self.at = at.ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.at)
    }
}

fn unpack(from: &Path, dir: &Path) -> io::Result<()> {
    let python = dir.join("python");
    unzip(&from.join("python.zip"), &python)?;
    unzip(
        &from.join("vapoursynth.whl"),
        &python.join("Lib/site-packages"),
    )?;
    // Without this file Python would look for its library elsewhere on the computer too.
    fs::write(
        python.join("python314._pth"),
        "python314.zip\r\n.\r\nLib\\site-packages\r\n",
    )?;

    let models = dir.join("models");
    fs::create_dir_all(&models)?;
    for piece in PIECES.iter().filter(|p| p.file.ends_with(".onnx")) {
        fs::copy(from.join(piece.file), models.join(piece.file))?;
    }
    let anime = Stretches::new(ANIME_SIZE)
        .with(0, File::open(from.join("anime.7z.head"))?)?
        .with(126_378_993, File::open(from.join("anime.7z.tail"))?)?;
    extract(anime, 0, |name| {
        let name = name.strip_prefix("animejanai/onnx/2x_AnimeJaNai_")?;
        // The two that `anime.vpy` runs.
        (name.starts_with("HD_V3.1_Balanced") || name.starts_with("SD_V1"))
            .then(|| models.join(format!("2x_AnimeJaNai_{name}")))
    })?;

    let vsmlrt = dir.join("vsmlrt");
    extract(File::open(from.join("vsmlrt.7z"))?, 0, |name| {
        (name == "vsmlrt.py").then(|| vsmlrt.join(name))
    })?;
    let second = from.join("engine.7z.002");
    let engine = Stretches::new(ENGINE_1_SIZE + size(&second))
        .with(0, io::Cursor::new(ENGINE_START))?
        .with(ENGINE_FROM, File::open(from.join("engine.7z.001"))?)?
        .with(ENGINE_1_SIZE, File::open(second)?)?;
    extract(engine, 1, |name| {
        let cuda = name.strip_prefix("vsmlrt-cuda/");
        // Another engine's, for which there is no script here.
        let wanted = cuda.map_or(name == "vstrt.dll", |n| !n.contains("rtx"));
        wanted.then(|| vsmlrt.join(name))
    })
}

/// Writes the files of one block that `to` gives a place, checked against the archive's sums.
fn extract(
    mut archive: impl Read + Seek,
    block: usize,
    to: impl Fn(&str) -> Option<PathBuf>,
) -> io::Result<()> {
    let password = Password::empty();
    let listed = Archive::read(&mut archive, &password).map_err(io::Error::other)?;
    let threads = std::thread::available_parallelism().map_or(2, |n| n.get().min(4)) as u32;
    let mut failed = None;
    BlockDecoder::new(threads, block, &listed, &password, &mut archive)
        .for_each_entries(&mut |entry, reader| {
            let name = entry.name().replace('\\', "/");
            let done = match to(&name).filter(|_| !entry.is_directory()) {
                Some(file) => (file.parent().map_or(Ok(()), fs::create_dir_all))
                    .and_then(|()| File::create(&file))
                    .and_then(|mut out| io::copy(reader, &mut out)),
                None => io::copy(reader, &mut io::sink()),
            };
            Ok(done.map_err(|e| failed = Some(e)).is_ok())
        })
        .map_err(io::Error::other)?;
    failed.map_or(Ok(()), Err)
}

fn unzip(file: &Path, dir: &Path) -> io::Result<()> {
    let mut zip = zip::ZipArchive::new(File::open(file)?).map_err(io::Error::other)?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(io::Error::other)?;
        let Some(name) = entry.enclosed_name() else {
            continue;
        };
        if entry.is_dir() || name.extension().is_some_and(|e| e == "pdb") {
            continue;
        }
        let out = dir.join(name);
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent)?;
        }
        io::copy(&mut entry, &mut File::create(out)?)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaves_an_mpv_conf_with_its_own_upscalers() {
        assert!(has_own("scale=x\n[upscaler-a]\nvf=b"));
        assert!(has_own("  vf=vapoursynth=a.vpy"));
        assert!(!has_own("# vf=vapoursynth=a.vpy\nscale=lanczos\n[4k]"));
    }

    #[test]
    fn writes_the_profiles_for_what_is_there() {
        let root = std::env::temp_dir().join(format!("ai-upscalers-{}", std::process::id()));
        let place = Place::new(root.clone());
        let names = |read: Vec<PathBuf>| {
            (read.iter())
                .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(names(place.profiles(false).unwrap()), [PICTURE]);
        assert_eq!(names(place.profiles(true).unwrap()), [PICTURE, RTX]);
        assert_eq!(place.ai_conf(), None);
        fs::write(place.dir().join(DONE), "").unwrap();
        assert_eq!(names(place.profiles(true).unwrap()), [PICTURE, RTX, AI]);
        let conf = place.ai_conf().unwrap();
        assert!(has_own(&conf) && !conf.contains("__DIR__") && !conf.contains('\\'));
        place.remove();
        assert!(!root.exists());
    }

    #[test]
    fn reads_how_many_sizes_are_built() {
        assert_eq!(sizes("sizes 5 17"), Some((5, 17)));
        for other in ["next", "sizes 5", "a.onnx 1920x1080: 1"] {
            assert_eq!(sizes(other), None, "{other}");
        }
    }

    #[test]
    fn reads_only_what_was_fetched() {
        let mut archive = Stretches::new(10)
            .with(0, io::Cursor::new(b"ab"))
            .unwrap()
            .with(6, io::Cursor::new(b"ghij"))
            .unwrap();
        let mut text = [0; 2];
        archive.read_exact(&mut text).unwrap();
        assert_eq!(&text, b"ab");
        assert!(archive.read(&mut text).is_err());
        archive.seek(SeekFrom::End(-3)).unwrap();
        let mut rest = String::new();
        archive.read_to_string(&mut rest).unwrap();
        assert_eq!(rest, "hij");
    }
}
