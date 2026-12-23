//! Fork: upscales video for the TV app. A process of its own (`--upscale-server`) answers paired TVs
//! on the home network; for what a TV plays it runs a worker (`--upscale-worker`), libmpv with one of
//! mpv.conf's `[upscaler-*]` AI presets encoding to HLS pieces. Every piece holds the same number of
//! frames and keeps the video's own times, so a worker started anywhere makes the same pieces.
//! Only the picture is sent: the TV plays the file's own sound and subtitles.
//!
//! Each video's pieces are kept in a folder of its own on a roomy drive, so skipping and watching
//! again need no work twice. What the TV is about to need comes first, then the rest of the video,
//! then the episode after it. The oldest go once they take too much room.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::mpv::{Event, Kind, Mpv};

pub const PORT: u16 = 47610;
/// What a TV broadcasts to find computers.
const HELLO: &[u8] = b"aiostreams-upscaling?";
/// The longest a TV has to enter the code, and how many wrong ones end it.
const CODE_LIFE: Duration = Duration::from_secs(600);
const CODE_TRIES: usize = 5;
const PIECE_SECONDS: f64 = 2.0;
/// Where the drive is full, only this many pieces ahead of the last one asked for are made, and this
/// many kept behind it.
const AHEAD: u64 = 25;
const BEHIND: u64 = 15;
/// A gap at least this many pieces ahead can wait for what is being made now.
const URGENT: u64 = 30;
/// The most room all kept videos may take, and what stays free on their drive.
const KEEP_BYTES: u64 = 60 << 30;
const SPARE_BYTES: u64 = 20 << 30;
const KEEP_FOR: Duration = Duration::from_secs(7 * 24 * 3600);
/// The folder on the drive.
const FOLDER: &str = "AIOStreams upscaled";
/// How long the next episode is still worked on once nothing plays.
const GRACE: Duration = Duration::from_secs(90);
/// How often the room left is looked at.
const ROOM_EVERY: Duration = Duration::from_secs(5);
/// How often a video whose worker broke off is taken up again.
const TRIES: u32 = 4;
/// Within this many pieces of the newest one a request waits instead of starting over there.
const NEAR: u64 = 4;
const PIECE_WAIT: Duration = Duration::from_secs(20);
/// A TV that has gone quiet; it asks for the state every few seconds even while paused.
const QUIET: Duration = Duration::from_secs(45);
/// The AI engine for a new picture size takes minutes to build, once.
const BUILD_LIMIT: Duration = Duration::from_secs(600);
const MAX_CONNECTIONS: usize = 32;
const MAX_BODY: usize = 64 << 10;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Tv {
    pub name: String,
    token: String,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub enabled: bool,
    pub tvs: Vec<Tv>,
    /// The app's own choice for anime, used where it is an AI preset.
    pub anime_upscaler: Option<String>,
    /// The drive to keep pieces on, by its root; else the one with the most room.
    pub drive: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Code {
    code: String,
    expires: u64,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn random(bytes: usize) -> Result<Vec<u8>, String> {
    let mut buffer = vec![0; bytes];
    getrandom::fill(&mut buffer).map_err(|e| e.to_string())?;
    Ok(buffer)
}

fn secret() -> Result<String, String> {
    Ok(random(16)?.iter().map(|b| format!("{b:02x}")).collect())
}

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (a, b)| d | (a ^ b)) == 0
}

/// The files the app and the server share.
#[derive(Clone)]
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn read<T: for<'a> Deserialize<'a>>(&self, name: &str) -> Option<T> {
        let text = std::fs::read_to_string(self.dir.join(name)).ok()?;
        serde_json::from_str(&text).ok()
    }

    fn write(&self, name: &str, value: &impl Serialize) -> Result<(), String> {
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
        // The other process never reads half a file.
        let part = self.dir.join(format!("{name}.{}", std::process::id()));
        std::fs::write(&part, text).map_err(|e| e.to_string())?;
        std::fs::rename(&part, self.dir.join(name)).map_err(|e| e.to_string())
    }

    pub fn config(&self) -> Config {
        self.read("config.json").unwrap_or_default()
    }

    fn change(&self, change: impl FnOnce(&mut Config)) -> Result<Config, String> {
        let mut config = self.config();
        change(&mut config);
        self.write("config.json", &config)?;
        Ok(config)
    }

    pub fn enable(&self, on: bool) -> Result<Config, String> {
        self.change(|c| c.enabled = on)
    }

    pub fn keep_on(&self, drive: &str) -> Result<Config, String> {
        self.change(|c| c.drive = Some(drive.to_owned()))
    }

    pub fn forget(&self) -> Result<Config, String> {
        self.change(|c| c.tvs.clear())
    }

    pub fn choose(&self, anime: Option<&str>) {
        if self.config().anime_upscaler.as_deref() != anime {
            let _ = self.change(|c| c.anime_upscaler = anime.map(str::to_owned));
        }
    }

    /// Ends a running server, whose files an update is about to replace. The updated app starts its own.
    pub fn hold(&self) {
        let _ = self.write("hold.json", &now());
    }

    fn held_since(&self, started: u64) -> bool {
        self.read::<u64>("hold.json").is_some_and(|at| at > started)
    }

    /// A code for a TV to enter, the current one while it lasts.
    pub fn code(&self) -> Result<String, String> {
        if let Some(code) = self.live_code() {
            return Ok(code);
        }
        let bytes = random(4)?;
        let number = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let code = format!("{:06}", number % 1_000_000);
        let expires = now() + CODE_LIFE.as_secs();
        self.write(
            "code.json",
            &Code {
                code: code.clone(),
                expires,
            },
        )?;
        Ok(code)
    }

    fn live_code(&self) -> Option<String> {
        self.read::<Code>("code.json")
            .filter(|c| c.expires > now())
            .map(|c| c.code)
    }

    fn end_code(&self) {
        let _ = std::fs::remove_file(self.dir.join("code.json"));
    }
}

/// This computer's address on the home network, for a TV that can't find it by itself.
pub fn address() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    // Nothing is sent; connecting only picks the way out.
    socket.connect("192.0.2.1:9").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if ip.is_private() => Some(ip.to_string()),
        _ => None,
    }
}

pub fn running() -> bool {
    TcpStream::connect_timeout(&([127, 0, 0, 1], PORT).into(), Duration::from_millis(300)).is_ok()
}

/// The `vf` of the AI preset to use, by the app's choice for anime where that is one.
fn filter(conf: &str, chosen: Option<&str>) -> Option<(String, String)> {
    let mut presets: Vec<(String, String)> = Vec::new();
    let mut section = None;
    for line in conf.lines().map(str::trim) {
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            section = name.starts_with("upscaler-").then(|| name.to_owned());
        } else if let (Some(name), Some((key, value))) = (&section, line.split_once('='))
            && key.trim() == "vf"
            && value.contains("vapoursynth")
        {
            presets.push((name.clone(), value.trim().to_owned()));
        }
    }
    let by = |wanted: &dyn Fn(&str) -> bool| presets.iter().find(|(name, _)| wanted(name));
    by(&|name| Some(name) == chosen)
        .or_else(|| by(&|name| name.contains("anime") && name.contains("4k")))
        .or_else(|| by(&|name| name.contains("anime")))
        .cloned()
}

/// Where frame `n` of a video at `num/den` frames a second falls, and how they group into pieces.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Rate {
    num: u64,
    den: u64,
    /// Frames in a piece.
    frames: u64,
}

impl Rate {
    /// The standard rate a container's rounded one means.
    fn new(fps: f64) -> Option<Self> {
        const RATES: [(u64, u64); 5] = [(24000, 1001), (24, 1), (25, 1), (30000, 1001), (30, 1)];
        RATES
            .iter()
            .map(|&(num, den)| Rate {
                num,
                den,
                frames: (PIECE_SECONDS * num as f64 / den as f64).round() as u64,
            })
            .min_by(|a, b| (a.fps() - fps).abs().total_cmp(&(b.fps() - fps).abs()))
            .filter(|r| (r.fps() - fps).abs() < 0.05)
    }

    fn fps(self) -> f64 {
        self.num as f64 / self.den as f64
    }

    fn piece(self) -> f64 {
        self.frames as f64 / self.fps()
    }

    fn piece_at(self, ms: f64) -> u64 {
        (ms.max(0.0) / 1000.0 / self.piece() + 1e-6) as u64
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    /// Names the video whatever its address, which can change from one time to the next.
    #[serde(default)]
    key: Option<String>,
    url: String,
    #[serde(default)]
    headers: HashMap<String, String>,
    position_ms: f64,
    duration_ms: f64,
    frame_rate: f64,
    width: u64,
    height: u64,
}

/// The episode after the one that plays, taken to be like it.
#[derive(Debug, Clone, Deserialize)]
pub struct Next {
    key: String,
    url: String,
    #[serde(default)]
    headers: HashMap<String, String>,
}

/// `%n%` quotes the next `n` bytes in mpv's lists.
fn quoted(value: &str) -> String {
    format!("%{}%{value}", value.len())
}

/// What the worker gives mpv to make pieces from `piece` on into `dir`.
fn options(
    headers: &HashMap<String, String>,
    rate: Rate,
    vf: &str,
    piece: u64,
    dir: &Path,
) -> Vec<(String, String)> {
    let path = |name: &str| dir.join(name).to_string_lossy().replace('\\', "/");
    // Half a frame early, so rounded times still start on the piece's first frame.
    let from = (piece as f64 * rate.piece() - 0.5 / rate.fps()).max(0.0);
    let trim = if piece > 0 {
        format!("trim=start={from:.6},")
    } else {
        String::new()
    };
    let headers: Vec<String> = headers
        .iter()
        .map(|(k, v)| quoted(&format!("{k}: {v}")))
        .collect();
    [
        ("config", "no".to_owned()),
        ("ytdl", "no".into()),
        ("load-scripts", "no".into()),
        ("hwdec", "d3d11va-copy".into()),
        ("aid", "no".into()),
        ("sid", "no".into()),
        ("cache", "yes".into()),
        ("demuxer-max-bytes", "256MiB".into()),
        ("rebase-start-time", "no".into()),
        ("orawts", "yes".into()),
        // An exact seek would upscale everything from the keyframe on, only to drop it.
        ("hr-seek", "no".into()),
        ("start", format!("{from:.6}")),
        (
            "stream-lavf-o",
            "reconnect=1,reconnect_streamed=1,reconnect_delay_max=15".into(),
        ),
        ("http-header-fields", headers.join(",")),
        (
            "vf",
            format!("fps=fps={}/{},{trim}{vf}", rate.num, rate.den),
        ),
        ("ovc", "hevc_nvenc".into()),
        (
            "ovcopts",
            format!(
                "preset=p4,rc=vbr,cq=20,b=0,maxrate=40M,bufsize=40M,profile=main10,bf=0,no-scenecut=1,forced-idr=1,g={}",
                rate.frames
            ),
        ),
        ("of", "hls".into()),
        (
            "ofopts",
            // A little short of a piece, so each ends at the next keyframe.
            format!(
                "hls_time={:.3},hls_list_size=0,hls_flags=temp_file,start_number={piece},hls_segment_filename={}",
                rate.piece() - 0.1,
                quoted(&path("%d.ts"))
            ),
        ),
        ("o", path(&format!("{piece}.m3u8"))),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_owned(), v))
    .collect()
}

#[derive(Serialize, Deserialize)]
struct Job {
    library: PathBuf,
    url: String,
    options: Vec<(String, String)>,
    /// Where the server says `pause` and `resume`. A read left waiting on stdin would hang the
    /// Python that VapourSynth starts, which looks at stdin too.
    control: u16,
}

/// The worker process: one job from stdin, then what comes over `control`, ending with it.
pub fn work(prepare: impl Fn(&Path)) -> i32 {
    let mut text = String::new();
    if std::io::stdin().read_to_string(&mut text).is_err() {
        return 2;
    }
    let Ok(job) = serde_json::from_str::<Job>(&text) else {
        return 2;
    };
    let Ok(control) = TcpStream::connect(("127.0.0.1", job.control)) else {
        return 2;
    };
    prepare(&job.library);
    let options: Vec<(&str, &str)> = job
        .options
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let mpv = match Mpv::new(&job.library, &options) {
        Ok(mpv) => Arc::new(mpv),
        Err(e) => {
            println!("failed {e}");
            return 1;
        }
    };
    let _ = mpv.request_log_messages("warn");
    if let Err(e) = mpv.command(&["loadfile", &job.url]) {
        println!("failed {e}");
        return 1;
    }
    let told = mpv.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(control).lines().map_while(Result::ok) {
            let _ = match line.as_str() {
                "pause" => told.set_property("pause", "yes"),
                "resume" => told.set_property("pause", "no"),
                _ => Ok(()),
            };
        }
        // The server ended or let go of this worker.
        std::process::exit(0);
    });
    loop {
        match mpv.wait_event(1.0, |_| false) {
            Some(Event::Log {
                prefix,
                level,
                text,
            }) => {
                let text = text.trim();
                // Otherwise mpv would go on without upscaling.
                if text.contains("Disabling filter") {
                    println!("failed the upscaler could not start");
                    return 1;
                }
                if !text.is_empty() && !text.contains("has duration 0") {
                    println!("log {level} {prefix}: {text}");
                }
            }
            Some(Event::FileLoaded) => {
                let read = |name| {
                    mpv.get_property(name, Kind::Double)
                        .and_then(|v| v.as_f64())
                };
                println!(
                    "source {} {} {}",
                    read("duration").unwrap_or(0.0),
                    read("current-tracks/video/demux-fps").unwrap_or(0.0),
                    read("current-tracks/video/demux-h").unwrap_or(0.0)
                );
            }
            Some(Event::EndFile { reason: "eof", .. }) => break,
            Some(Event::EndFile { error, .. }) => {
                println!("failed {}", error.unwrap_or_else(|| "stopped".into()));
                return 1;
            }
            Some(Event::Shutdown) => break,
            _ => {}
        }
    }
    // Ending mpv writes the last piece. The input thread may still hold it, so it can't be dropped.
    mpv.finish();
    println!("done");
    std::process::exit(0)
}

/// What a worker says of the file it opened.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Source {
    seconds: f64,
    fps: f64,
    height: f64,
}

impl Source {
    fn read(text: &str) -> Option<Self> {
        let mut numbers = text.split(' ').map(|n| n.parse().ok());
        let mut next = || numbers.next().flatten();
        Some(Self {
            seconds: next()?,
            fps: next()?,
            height: next()?,
        })
    }
}

/// Makes the pieces of one gap.
struct Worker {
    child: Child,
    control: TcpStream,
    /// The video it is for, by its folder's name.
    video: String,
    dir: PathBuf,
    first: u64,
    /// The piece it makes now.
    at: u64,
    /// The piece after its gap, which is there already.
    end: u64,
    started: Instant,
    paused: bool,
    /// Every piece it will make is there.
    done: Arc<AtomicBool>,
    failed: Arc<Mutex<Option<String>>>,
    source: Arc<Mutex<Option<Source>>>,
}

impl Worker {
    fn tell(&mut self, word: &str) {
        let _ = writeln!(self.control, "{word}");
    }

    fn pause(&mut self, on: bool) {
        if self.paused != on {
            self.paused = on;
            self.tell(if on { "pause" } else { "resume" });
        }
    }

    fn failure(&self) -> Option<String> {
        self.failed.lock().ok().and_then(|f| f.clone())
    }

    fn end(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let Ok(files) = std::fs::read_dir(&self.dir) else {
            return;
        };
        for file in files.flatten() {
            let name = file.file_name();
            let name = name.to_string_lossy();
            if name.ends_with(".tmp") || name.ends_with(".m3u8") {
                let _ = std::fs::remove_file(file.path());
            }
        }
    }
}

/// What is kept beside a video's pieces.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct Info {
    seconds: Option<f64>,
    /// The picture's last piece is the one before.
    finish: Option<u64>,
}

struct Video {
    /// Its folder's name.
    id: String,
    dir: PathBuf,
    url: String,
    headers: HashMap<String, String>,
    rate: Rate,
    vf: String,
    /// The picture size and filter an AI engine is built for.
    engine: String,
    info: Info,
    /// The pieces there are, by their size.
    have: BTreeMap<u64, u64>,
    tries: u32,
}

/// The same for the same text on every start, unlike the standard library's.
fn hash(text: &str) -> String {
    let fnv = |seed: u64| {
        text.bytes().fold(seed, |h, b| {
            (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3)
        })
    };
    format!(
        "{:016x}{:016x}",
        fnv(0xcbf2_9ce4_8422_2325),
        fnv(0x9ae1_6a3b_2f90_404f)
    )
}

impl Video {
    fn id(key: &str, rate: Rate, vf: &str) -> String {
        hash(&format!("{key}\n{}/{}\n{vf}", rate.num, rate.den))
    }

    fn open(
        root: &Path,
        key: &str,
        (url, headers): (String, HashMap<String, String>),
        rate: Rate,
        (vf, engine): (String, String),
    ) -> Result<Self, String> {
        let id = Self::id(key, rate, &vf);
        let dir = root.join(&id);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        // Its time is when the video was last wanted.
        std::fs::write(dir.join("used"), "").map_err(|e| e.to_string())?;
        let info = std::fs::read_to_string(dir.join("info.json"))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        Ok(Self {
            have: pieces_in(&dir),
            id,
            dir,
            url,
            headers,
            rate,
            vf,
            engine,
            info,
            tries: 0,
        })
    }

    fn save(&self) {
        if let Ok(text) = serde_json::to_string(&self.info) {
            let _ = std::fs::write(self.dir.join("info.json"), text);
        }
    }

    /// How many pieces the file's length makes.
    fn pieces(&self) -> Option<u64> {
        self.info
            .seconds
            .map(|s| (s / self.rate.piece()).ceil().max(1.0) as u64)
    }

    /// The piece after the last there is a picture for, as far as known.
    fn end(&self) -> u64 {
        self.info.finish.or(self.pieces()).unwrap_or(u64::MAX)
    }

    fn missing(&self, from: u64) -> Option<u64> {
        let end = self.end();
        let mut n = from;
        for (&there, _) in self.have.range(from..) {
            if there != n {
                break;
            }
            n += 1;
        }
        (n < end).then_some(n)
    }

    /// Where the gap `piece` is in ends.
    fn gap_end(&self, piece: u64) -> u64 {
        self.have
            .range(piece..)
            .next()
            .map_or(self.end(), |(&n, _)| n)
    }

    /// The stretches there are, each as its first piece and the one after its last.
    fn stretches(&self) -> Vec<(u64, u64)> {
        let mut found: Vec<(u64, u64)> = Vec::new();
        for &n in self.have.keys() {
            match found.last_mut() {
                Some((_, to)) if *to == n => *to += 1,
                _ => found.push((n, n + 1)),
            }
        }
        // Past the picture there is nothing to wait for.
        if let (Some(finish), Some(pieces)) = (self.info.finish, self.pieces())
            && let Some((_, to)) = found.last_mut()
            && *to == finish
        {
            *to = pieces.max(finish);
        }
        found
    }

    fn bytes(&self) -> u64 {
        self.have.values().sum()
    }

    fn drop_piece(&mut self, n: u64) {
        self.have.remove(&n);
        let _ = std::fs::remove_file(self.dir.join(format!("{n}.ts")));
    }

    fn playlist(&self) -> String {
        let piece = self.rate.piece();
        let total = self.info.seconds.unwrap_or(0.0);
        let mut text = format!(
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:{}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-INDEPENDENT-SEGMENTS\n",
            piece.ceil()
        );
        for n in 0..self.pieces().unwrap_or(0) {
            let length = (total - n as f64 * piece).clamp(0.001, piece);
            text += &format!("#EXTINF:{length:.6},\n{n}.ts\n");
        }
        text + "#EXT-X-ENDLIST\n"
    }
}

fn pieces_in(dir: &Path) -> BTreeMap<u64, u64> {
    let Ok(files) = std::fs::read_dir(dir) else {
        return BTreeMap::new();
    };
    files
        .flatten()
        .filter_map(|file| {
            let name = file.file_name();
            let n = name.to_str()?.strip_suffix(".ts")?.parse().ok()?;
            Some((n, file.metadata().ok()?.len()))
        })
        .collect()
}

/// The folders of videos in `root`, which nothing else is touched beside.
fn kept(root: &Path) -> Vec<(String, PathBuf)> {
    let Ok(dirs) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    dirs.flatten()
        .filter(|d| d.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|d| Some((d.file_name().into_string().ok()?, d.path())))
        .filter(|(name, _)| name.len() == 32 && name.bytes().all(|b| b.is_ascii_hexdigit()))
        .collect()
}

fn clear(root: &Path) {
    for (_, dir) in kept(root) {
        let _ = std::fs::remove_dir_all(dir);
    }
    // Only once empty.
    let _ = std::fs::remove_dir(root);
}

/// A video nobody plays now.
struct Old {
    dir: PathBuf,
    bytes: u64,
    used: SystemTime,
}

struct Session {
    id: String,
    /// What plays, by its folder's name.
    video: String,
    /// The piece the TV last asked for or skipped to.
    wanted: u64,
    seen: Instant,
    failed: Option<String>,
}

#[derive(Default)]
struct State {
    root: PathBuf,
    session: Option<Session>,
    /// What plays and what plays next.
    videos: Vec<Video>,
    next: Option<String>,
    /// When the last session ended.
    ended: Option<Instant>,
    worker: Option<Worker>,
    /// Engines that have worked before, so their workers can be ended at any time.
    built: HashSet<String>,
    old: Vec<Old>,
    room_at: Option<Instant>,
}

/// What to do about the worker.
#[derive(Debug, PartialEq)]
enum Plan {
    Keep,
    Make { video: String, piece: u64 },
    Rest,
}

impl State {
    fn video(&mut self, id: &str) -> Option<&mut Video> {
        self.videos.iter_mut().find(|v| v.id == id)
    }

    /// What is worth making: what plays from where the TV is on, then its earlier gaps, then the next.
    fn plan(&self) -> Plan {
        let running = |id: &str| self.worker.as_ref().filter(|w| w.video == id);
        let find = |id: &str| self.videos.iter().find(|v| v.id == id);
        if let Some(session) = self.session.as_ref().filter(|s| s.failed.is_none())
            && let Some(video) = find(&session.video)
        {
            let worker = running(&video.id);
            if let Some(piece) = video.missing(session.wanted) {
                let reached = worker.is_some_and(|w| w.at <= piece && piece <= w.at + NEAR);
                if reached || (worker.is_some() && piece - session.wanted >= URGENT) {
                    return Plan::Keep;
                }
                return Plan::Make {
                    video: video.id.clone(),
                    piece,
                };
            }
            if let Some(piece) = video.missing(0) {
                return if worker.is_some() {
                    Plan::Keep
                } else {
                    Plan::Make {
                        video: video.id.clone(),
                        piece,
                    }
                };
            }
        }
        let wanted = self.session.is_some() || self.ended.is_some_and(|at| at.elapsed() < GRACE);
        if let Some(video) = self.next.as_deref().filter(|_| wanted).and_then(find)
            && let Some(piece) = video.missing(0)
        {
            return if running(&video.id).is_some() {
                Plan::Keep
            } else {
                Plan::Make {
                    video: video.id.clone(),
                    piece,
                }
            };
        }
        Plan::Rest
    }

    /// Ending a worker that builds an engine would have the next one start on it all over.
    fn builds(&self) -> bool {
        self.worker.as_ref().is_some_and(|w| {
            w.at == w.first
                && w.failure().is_none()
                && w.started.elapsed() < BUILD_LIMIT
                && self
                    .videos
                    .iter()
                    .any(|v| v.id == w.video && !self.built.contains(&v.engine))
        })
    }

    fn failed(&mut self, id: &str, why: String) {
        log::warn!("worker: {why}");
        if self.next.as_deref() == Some(id) {
            self.next = None;
        }
        if let Some(session) = self.session.as_mut().filter(|s| s.video == id) {
            session.failed = Some(why);
        }
    }

    /// Lets go of what neither plays nor plays next.
    fn tidy(&mut self) {
        let playing = self.session.as_ref().map(|s| s.video.clone());
        let working = self.worker.as_ref().map(|w| w.video.clone());
        let (keep, gone) = std::mem::take(&mut self.videos)
            .into_iter()
            .partition(|v| [&playing, &self.next, &working].contains(&&Some(v.id.clone())));
        self.videos = keep;
        for video in gone {
            self.old.push(Old {
                bytes: video.bytes(),
                dir: video.dir,
                used: SystemTime::now(),
            });
        }
    }

    /// Makes room on the drive; true where what plays may only be made a little ahead.
    fn make_room(&mut self, free: Option<u64>) -> bool {
        let used: u64 = self.videos.iter().map(Video::bytes).sum::<u64>()
            + self.old.iter().map(|o| o.bytes).sum::<u64>();
        let limit = free.map_or(KEEP_BYTES, |free| {
            KEEP_BYTES.min((used + free).saturating_sub(SPARE_BYTES))
        });
        let mut over = used.saturating_sub(limit);
        self.old.sort_by_key(|o| std::cmp::Reverse(o.used));
        while let Some(oldest) = self.old.last() {
            let stale = oldest.used.elapsed().is_ok_and(|age| age > KEEP_FOR);
            if over == 0 && !stale {
                break;
            }
            let _ = std::fs::remove_dir_all(&oldest.dir);
            over = over.saturating_sub(oldest.bytes);
            self.old.pop();
        }
        if over == 0 {
            return false;
        }
        // The next episode is only worth what the one that plays leaves.
        if let Some(next) = self.next.take() {
            if self.worker.as_ref().is_some_and(|w| w.video == next)
                && let Some(worker) = self.worker.take()
            {
                worker.end();
            }
            self.tidy();
            return true;
        }
        if let Some((id, wanted)) = self.session.as_ref().map(|s| (s.video.clone(), s.wanted))
            && let Some(video) = self.video(&id)
        {
            let before = wanted.saturating_sub(BEHIND);
            while over > 0
                && let Some((&n, &bytes)) = video.have.iter().next()
                && n < before
            {
                video.drop_piece(n);
                over = over.saturating_sub(bytes);
            }
        }
        true
    }
}

pub struct Setup {
    pub store: Store,
    pub mpv_conf: PathBuf,
    pub library: PathBuf,
    /// Where to keep pieces if no drive will do.
    pub cache: PathBuf,
    /// The computer's own drives by their roots, with their free bytes.
    pub drives: fn() -> Vec<(PathBuf, u64)>,
    pub port: u16,
    pub name: String,
    pub version: &'static str,
    pub bind: &'static str,
    /// Keeps the computer from sleeping; always called on one thread.
    pub awake: fn(bool),
}

struct Server {
    setup: Setup,
    state: Mutex<State>,
    tries: AtomicUsize,
    connections: AtomicUsize,
}

/// Runs until the setting is turned off; false where another copy already does.
pub fn serve(setup: Setup) -> Result<(), String> {
    let listener = TcpListener::bind((setup.bind, setup.port)).map_err(|e| e.to_string())?;
    let built = setup
        .store
        .read::<HashSet<String>>("engines.json")
        .unwrap_or_default();
    let server = Arc::new(Server {
        setup,
        state: Mutex::new(State {
            built,
            ..State::default()
        }),
        tries: AtomicUsize::new(0),
        connections: AtomicUsize::new(0),
    });
    log::info!("upscaling for TVs on port {}", server.setup.port);
    let found = server.clone();
    std::thread::spawn(move || found.answer_search());
    let accepted = server.clone();
    std::thread::spawn(move || {
        for client in listener.incoming().flatten() {
            let server = accepted.clone();
            if server.connections.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                server.connections.fetch_sub(1, Ordering::SeqCst);
                continue;
            }
            std::thread::spawn(move || {
                if let Err(e) = server.answer(client) {
                    log::debug!("connection: {e}");
                }
                server.connections.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    let (mut awake, started) = (false, now());
    while server.setup.store.config().enabled && !server.setup.store.held_since(started) {
        std::thread::sleep(Duration::from_millis(500));
        let busy = server.tend();
        if busy != awake {
            awake = busy;
            (server.setup.awake)(busy);
        }
    }
    log::info!("turned off");
    let mut state = server.lock();
    state.session = None;
    state.next = None;
    if let Some(worker) = state.worker.take() {
        worker.end();
    }
    if !server.setup.store.config().enabled
        && let Some(root) = server.setup.store.read::<PathBuf>("folder.json")
    {
        clear(&root);
    }
    Ok(())
}

fn at_home(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        IpAddr::V6(ip) => ip.is_loopback(),
    }
}

struct Request {
    method: String,
    path: String,
    token: Option<String>,
    body: Vec<u8>,
}

fn read_request(client: &TcpStream) -> Result<Request, String> {
    let mut input = BufReader::new(client).take(MAX_BODY as u64 + (16 << 10));
    let mut line = || -> Result<String, String> {
        let mut text = String::new();
        input.read_line(&mut text).map_err(|e| e.to_string())?;
        Ok(text.trim_end().to_owned())
    };
    let first = line()?;
    let mut words = first.split(' ');
    let (Some(method), Some(path)) = (words.next(), words.next()) else {
        return Err("not HTTP".into());
    };
    let (method, path) = (method.to_owned(), path.to_owned());
    let (mut length, mut token) = (0, None);
    loop {
        let header = line()?;
        let Some((name, value)) = header.split_once(':') else {
            break;
        };
        match name.to_ascii_lowercase().as_str() {
            "content-length" => length = value.trim().parse().unwrap_or(0),
            "authorization" => token = value.trim().strip_prefix("Bearer ").map(str::to_owned),
            _ => {}
        }
    }
    if length > MAX_BODY {
        return Err("too long".into());
    }
    let mut body = vec![0; length];
    input.read_exact(&mut body).map_err(|e| e.to_string())?;
    Ok(Request {
        method,
        path,
        token,
        body,
    })
}

struct Reply {
    status: &'static str,
    kind: &'static str,
    body: Vec<u8>,
}

impl Reply {
    fn json(value: Value) -> Self {
        Self {
            status: "200 OK",
            kind: "application/json",
            body: value.to_string().into_bytes(),
        }
    }

    fn error(status: &'static str) -> Self {
        Self {
            status,
            kind: "text/plain",
            body: Vec::new(),
        }
    }
}

const NOT_FOUND: &str = "404 Not Found";
const FORBIDDEN: &str = "403 Forbidden";
const BAD: &str = "400 Bad Request";

impl Server {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn answer_search(&self) {
        let Ok(socket) = UdpSocket::bind((self.setup.bind, self.setup.port)) else {
            return;
        };
        let mut buffer = [0; 64];
        loop {
            let Ok((read, from)) = socket.recv_from(&mut buffer) else {
                std::thread::sleep(Duration::from_millis(200));
                continue;
            };
            if &buffer[..read] == HELLO && at_home(from.ip()) {
                let _ = socket.send_to(self.hello().to_string().as_bytes(), from);
            }
        }
    }

    fn hello(&self) -> Value {
        json!({ "name": self.setup.name, "port": self.setup.port, "version": self.setup.version })
    }

    fn answer(&self, mut client: TcpStream) -> Result<(), String> {
        let peer = client.peer_addr().map_err(|e| e.to_string())?;
        if !at_home(peer.ip()) {
            return Err("not from the home network".into());
        }
        let _ = client.set_read_timeout(Some(Duration::from_secs(5)));
        let _ = client.set_write_timeout(Some(Duration::from_secs(60)));
        let request = read_request(&client)?;
        let reply = self.route(&request);
        let head = format!(
            "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            reply.status,
            reply.kind,
            reply.body.len()
        );
        client
            .write_all(head.as_bytes())
            .and_then(|()| client.write_all(&reply.body))
            .map_err(|e| e.to_string())
    }

    fn route(&self, request: &Request) -> Reply {
        let body = || serde_json::from_slice::<Value>(&request.body).unwrap_or(Value::Null);
        let path: Vec<&str> = request.path.trim_start_matches('/').split('/').collect();
        match (request.method.as_str(), path.as_slice()) {
            ("GET", ["hello"]) => Reply::json(self.hello()),
            ("POST", ["pair"]) => self.pair(&body()),
            ("GET", ["paired"]) if self.paired(request) => Reply::json(self.hello()),
            ("POST", ["start"]) if self.paired(request) => {
                match serde_json::from_slice::<Start>(&request.body) {
                    Ok(start) => self.start(start),
                    Err(_) => Reply::error(BAD),
                }
            }
            ("POST", ["resume"]) if self.paired(request) => {
                let body = body();
                match (body["key"].as_str(), body["positionMs"].as_f64()) {
                    (Some(key), Some(ms)) => self.resume(key, ms),
                    _ => Reply::error(BAD),
                }
            }
            ("GET", ["paired"]) | ("POST", ["start" | "resume"]) => Reply::error(FORBIDDEN),
            // A session's id is as secret as the token, so the player needs no header.
            ("GET", ["s", id, "list.m3u8"]) => self.with(id, |_, video| Reply {
                status: "200 OK",
                kind: "application/vnd.apple.mpegurl",
                body: video.playlist().into_bytes(),
            }),
            ("GET", ["s", id, "state"]) => self.report(id),
            ("POST", ["s", id, "seek"]) => match body()["positionMs"].as_f64() {
                Some(ms) => self.seek(id, ms),
                None => Reply::error(BAD),
            },
            ("POST", ["s", id, "next"]) => {
                self.prepare(id, serde_json::from_slice(&request.body).ok())
            }
            ("POST", ["s", id, "stop"]) => {
                self.stop(Some(id));
                Reply::json(json!({}))
            }
            ("GET", ["s", id, piece]) => {
                match piece.strip_suffix(".ts").and_then(|n| n.parse().ok()) {
                    Some(n) => self.piece(id, n),
                    None => Reply::error(NOT_FOUND),
                }
            }
            _ => Reply::error(NOT_FOUND),
        }
    }

    fn paired(&self, request: &Request) -> bool {
        let Some(token) = &request.token else {
            return false;
        };
        let config = self.setup.store.config();
        config.enabled && config.tvs.iter().any(|tv| same(&tv.token, token))
    }

    fn pair(&self, body: &Value) -> Reply {
        let store = &self.setup.store;
        let (Some(code), Some(given)) = (store.live_code(), body["code"].as_str()) else {
            return Reply::error(FORBIDDEN);
        };
        if !same(&code, given.trim()) {
            if self.tries.fetch_add(1, Ordering::SeqCst) + 1 >= CODE_TRIES {
                self.tries.store(0, Ordering::SeqCst);
                store.end_code();
            }
            return Reply::error(FORBIDDEN);
        }
        self.tries.store(0, Ordering::SeqCst);
        store.end_code();
        let name: String = body["name"]
            .as_str()
            .unwrap_or("TV")
            .chars()
            .filter(|c| !c.is_control())
            .take(60)
            .collect();
        let saved = secret().and_then(|token| {
            let tv = Tv {
                name: name.clone(),
                token: token.clone(),
            };
            store.change(|c| c.tvs.push(tv)).map(|_| token)
        });
        match saved {
            Ok(token) => {
                log::info!("paired with {name}");
                Reply::json(json!({ "token": token, "name": self.setup.name }))
            }
            Err(e) => {
                log::warn!("pairing: {e}");
                Reply::error("500 Internal Server Error")
            }
        }
    }

    fn with(&self, id: &str, answer: impl FnOnce(&mut Session, &Video) -> Reply) -> Reply {
        let mut state = self.lock();
        let State {
            session, videos, ..
        } = &mut *state;
        if let Some(session) = session.as_mut().filter(|s| same(&s.id, id))
            && let Some(video) = videos.iter().find(|v| v.id == session.video)
        {
            session.seen = Instant::now();
            return answer(session, video);
        }
        Reply::error(NOT_FOUND)
    }

    /// The folder for pieces, on the drive picked or else the one with the most room.
    fn root(&self) -> PathBuf {
        let chosen = self.setup.store.config().drive.map(PathBuf::from);
        let mut drives = (self.setup.drives)();
        drives
            .sort_by_key(|(path, free)| (chosen.as_ref() != Some(path), std::cmp::Reverse(*free)));
        let usable = |root: &PathBuf| {
            let probe = root.join("used");
            std::fs::create_dir_all(root).is_ok()
                && std::fs::write(&probe, "").is_ok()
                && std::fs::remove_file(&probe).is_ok()
        };
        let root = drives
            .into_iter()
            .map(|(path, _)| path.join(FOLDER))
            .find(usable)
            .unwrap_or_else(|| self.setup.cache.clone());
        let store = &self.setup.store;
        let before = store.read::<PathBuf>("folder.json");
        if before.as_ref() != Some(&root) {
            if let Some(before) = before {
                clear(&before);
            }
            let _ = store.write("folder.json", &root);
            log::info!("keeping pieces in {}", root.display());
        }
        root
    }

    /// Free bytes on the drive `root` is on, where that is known.
    fn free(&self, root: &Path) -> Option<u64> {
        (self.setup.drives)()
            .into_iter()
            .find(|(path, _)| root.starts_with(path))
            .map(|(_, free)| free)
    }

    fn start(&self, start: Start) -> Reply {
        let no = |why: &str| Reply::json(json!({ "error": why }));
        if !(start.url.starts_with("http://") || start.url.starts_with("https://"))
            || !(start.duration_ms > 0.0 && start.duration_ms < 86_400_000.0)
        {
            return no("not a video this can upscale");
        }
        let Some(rate) = Rate::new(start.frame_rate) else {
            return no("its frame rate is not one this can keep up with");
        };
        if start.height > 1080 || start.width > 1920 || start.height < 144 {
            return no("it is not smaller than 4K already");
        }
        let conf = std::fs::read_to_string(&self.setup.mpv_conf).unwrap_or_default();
        let chosen = self.setup.store.config().anime_upscaler;
        let Some((preset, vf)) = filter(&conf, chosen.as_deref()) else {
            return no("this computer has no AI upscaler set up");
        };
        log::info!(
            "start {}x{} at {:.3} fps with {preset}",
            start.width,
            start.height,
            rate.fps()
        );
        let key = start.key.clone().unwrap_or_else(|| start.url.clone());
        let mut state = self.lock();
        let engine = format!("{}x{} {vf}", start.width, start.height);
        let video = Video::id(&key, rate, &vf);
        if state.video(&video).is_none() {
            state.session = None;
            state.next = None;
            let root = self.root();
            if root != state.root {
                // The folder before is gone.
                if let Some(worker) = state.worker.take() {
                    worker.end();
                }
                state.videos.clear();
                state.root = root;
            }
            let opened = Video::open(
                &state.root,
                &key,
                (start.url.clone(), start.headers.clone()),
                rate,
                (vf, engine),
            );
            match opened {
                Ok(opened) => state.videos.push(opened),
                Err(e) => {
                    log::warn!("folder: {e}");
                    return no("its drive can't be written to");
                }
            }
            let known: Vec<PathBuf> = state.videos.iter().map(|v| v.dir.clone()).collect();
            state.old = kept(&state.root)
                .into_iter()
                .filter(|(_, dir)| !known.contains(dir))
                .map(|(_, dir)| Old {
                    bytes: pieces_in(&dir).values().sum(),
                    used: std::fs::metadata(dir.join("used"))
                        .and_then(|m| m.modified())
                        .unwrap_or(UNIX_EPOCH),
                    dir,
                })
                .collect();
        }
        if let Some(video) = state.video(&video) {
            video.url = start.url;
            video.headers = start.headers;
            video.tries = 0;
            video.info.seconds = Some(start.duration_ms / 1000.0);
            video.save();
        }
        self.play(&mut state, video, start.position_ms)
    }

    /// Goes on with a video that is known here already, without the TV having opened it.
    fn resume(&self, key: &str, position_ms: f64) -> Reply {
        let mut state = self.lock();
        let found = state
            .videos
            .iter()
            .find(|v| {
                v.info.seconds.is_some() && v.tries < TRIES && v.id == Video::id(key, v.rate, &v.vf)
            })
            .map(|v| (v.id.clone(), v.rate.piece_at(position_ms), v.missing(0)));
        let Some((video, at, _)) = found else {
            return Reply::json(json!({ "error": "not known" }));
        };
        // Enough to play until the rest is there.
        let ready = state
            .video(&video)
            .is_some_and(|v| v.missing(at).is_none_or(|n| n >= at + NEAR));
        if !ready {
            return Reply::json(json!({ "error": "not ready" }));
        }
        self.play(&mut state, video, position_ms)
    }

    fn play(&self, state: &mut State, video: String, position_ms: f64) -> Reply {
        let Ok(id) = secret() else {
            return Reply::json(json!({ "error": "no randomness" }));
        };
        if state.next.as_ref() == Some(&video) {
            state.next = None;
        }
        let Some(played) = state.video(&video) else {
            return Reply::error(NOT_FOUND);
        };
        let (piece, seconds) = (played.rate.piece(), played.info.seconds.unwrap_or(0.0));
        let wanted = played.rate.piece_at(position_ms);
        state.session = Some(Session {
            id: id.clone(),
            video,
            wanted,
            seen: Instant::now(),
            failed: None,
        });
        self.advance(state);
        state.tidy();
        Reply::json(json!({
            "session": id,
            "pieceMs": piece * 1000.0,
            "durationMs": seconds * 1000.0,
        }))
    }

    /// Takes what is there to play next, or null for nothing.
    fn prepare(&self, id: &str, next: Option<Next>) -> Reply {
        let mut state = self.lock();
        let playing = state
            .session
            .as_ref()
            .filter(|s| same(&s.id, id))
            .map(|s| s.video.clone());
        let Some(playing) = playing.and_then(|p| state.videos.iter().find(|v| v.id == p)) else {
            return Reply::error(NOT_FOUND);
        };
        let Some(next) =
            next.filter(|n| n.url.starts_with("http://") || n.url.starts_with("https://"))
        else {
            state.next = None;
            self.advance(&mut state);
            state.tidy();
            return Reply::json(json!({}));
        };
        let (rate, vf) = (playing.rate, playing.vf.clone());
        let made_with = (vf.clone(), playing.engine.clone());
        let video = Video::id(&next.key, rate, &vf);
        if video == playing.id || state.next.as_ref() == Some(&video) {
            return Reply::json(json!({}));
        }
        if state.video(&video).is_none() {
            match Video::open(
                &state.root,
                &next.key,
                (next.url, next.headers),
                rate,
                made_with,
            ) {
                Ok(opened) => {
                    state.old.retain(|o| o.dir != opened.dir);
                    state.videos.push(opened);
                }
                Err(e) => log::warn!("next: {e}"),
            }
        }
        state.next = Some(video);
        self.advance(&mut state);
        state.tidy();
        Reply::json(json!({}))
    }

    /// Takes in what the worker made, and has it make what is worth the most next.
    fn advance(&self, state: &mut State) {
        self.collect(state);
        let plan = state.plan();
        if plan == Plan::Keep || (state.worker.is_some() && state.builds()) {
            return;
        }
        if let Some(worker) = state.worker.take() {
            worker.end();
        }
        let Plan::Make { video: id, piece } = plan else {
            return;
        };
        let Some(video) = state.videos.iter().find(|v| v.id == id) else {
            return;
        };
        let mut job = Job {
            library: self.setup.library.clone(),
            url: video.url.clone(),
            options: options(&video.headers, video.rate, &video.vf, piece, &video.dir),
            control: 0,
        };
        let playing = state.session.as_ref().is_some_and(|s| s.video == id);
        log::info!(
            "making {} from {:.0} s",
            if playing {
                "what plays"
            } else {
                "what plays next"
            },
            piece as f64 * video.rate.piece()
        );
        match run(&mut job, video, piece) {
            Ok(worker) => state.worker = Some(worker),
            Err(e) => state.failed(&id, e),
        }
    }

    fn collect(&self, state: &mut State) {
        let State {
            worker: slot,
            videos,
            built,
            ..
        } = state;
        let Some(worker) = slot.as_mut() else {
            return;
        };
        let Some(video) = videos.iter_mut().find(|v| v.id == worker.video) else {
            if let Some(worker) = slot.take() {
                worker.end();
            }
            return;
        };
        // Before looking for pieces, as the last is there once this says so.
        let done = worker.done.load(Ordering::SeqCst);
        let failure = worker.failure();
        while worker.at < worker.end
            && let Ok(piece) = std::fs::metadata(video.dir.join(format!("{}.ts", worker.at)))
        {
            video.have.insert(worker.at, piece.len());
            worker.at += 1;
        }
        let made = worker.at > worker.first;
        if made && !built.contains(&video.engine) {
            built.insert(video.engine.clone());
            if let Err(e) = self.setup.store.write("engines.json", built) {
                log::warn!("engines: {e}");
            }
        }
        let id = video.id.clone();
        let mut wrong = None;
        // The next episode was only taken to be like the one before.
        if video.info.seconds.is_none()
            && let Some(source) = worker.source.lock().ok().and_then(|s| *s)
        {
            log::info!("what plays next: {source:?}");
            // Not every file says its rate up front; the TV asks again with what it finds.
            let other = source.fps > 0.0 && Rate::new(source.fps) != Some(video.rate);
            if source.height > 1080.0 || other || source.seconds <= 0.0 {
                wrong = Some("what plays next is not like this".to_owned());
            } else {
                video.info.seconds = Some(source.seconds);
                worker.end = worker.end.min(video.end());
                video.save();
            }
        }
        let over = worker.at >= worker.end;
        if wrong.is_none() && !over && !done && failure.is_none() {
            return;
        }
        if wrong.is_none() && !over {
            let short = video.pieces().is_some_and(|all| worker.at + 5 < all);
            if done && !short {
                video.info.finish = Some(worker.at);
                video.save();
            } else {
                // The link broke off, so the last piece may be cut short.
                if done && made {
                    video.drop_piece(worker.at - 1);
                }
                video.tries += 1;
                let why = failure.unwrap_or_else(|| "the video broke off".into());
                if made && video.tries < TRIES {
                    log::warn!("worker: {why}; going on");
                } else {
                    wrong = Some(why);
                }
            }
        }
        if let Some(worker) = slot.take() {
            worker.end();
        }
        if let Some(why) = wrong {
            state.failed(&id, why);
        }
    }

    fn seek(&self, id: &str, ms: f64) -> Reply {
        let mut state = self.lock();
        let State {
            session, videos, ..
        } = &mut *state;
        let Some(session) = session.as_mut().filter(|s| same(&s.id, id)) else {
            return Reply::error(NOT_FOUND);
        };
        session.seen = Instant::now();
        if let Some(video) = videos.iter().find(|v| v.id == session.video) {
            session.wanted = video.rate.piece_at(ms).min(video.end().saturating_sub(1));
        }
        self.advance(&mut state);
        Reply::json(json!({}))
    }

    /// Which stretches are ready, and the one from the piece wanted on for TVs that know only one.
    fn report(&self, id: &str) -> Reply {
        let building = {
            let mut state = self.lock();
            self.advance(&mut state);
            state.builds()
        };
        self.with(id, |session, video| {
            let piece = video.rate.piece() * 1000.0;
            let ms = |n: u64| n as f64 * piece;
            let stretches = video.stretches();
            let near = stretches.iter().find(|(_, to)| *to > session.wanted);
            Reply::json(json!({
                "failed": session.failed,
                "building": building,
                "fromMs": near.map(|(from, _)| ms(*from)),
                "toMs": near.map(|(_, to)| ms(*to)),
                "ready": stretches.iter().map(|(from, to)| [ms(*from), ms(*to)]).collect::<Vec<_>>(),
            }))
        })
    }

    fn piece(&self, id: &str, n: u64) -> Reply {
        let deadline = Instant::now() + PIECE_WAIT;
        let mut asked = false;
        loop {
            let found = {
                let mut state = self.lock();
                let State {
                    session, videos, ..
                } = &mut *state;
                let Some(session) = session.as_mut().filter(|s| same(&s.id, id)) else {
                    return Reply::error(NOT_FOUND);
                };
                let Some(video) = videos.iter().find(|v| v.id == session.video) else {
                    return Reply::error(NOT_FOUND);
                };
                session.seen = Instant::now();
                if video.pieces().is_none_or(|all| n >= all) {
                    return Reply::error(NOT_FOUND);
                }
                if !asked {
                    asked = true;
                    session.wanted = n;
                }
                if video.info.finish.is_some_and(|finish| n >= finish) {
                    // Sound that goes on after the picture.
                    return Reply {
                        status: "200 OK",
                        kind: "video/mp2t",
                        body: Vec::new(),
                    };
                }
                if video.have.contains_key(&n) {
                    Some(video.dir.join(format!("{n}.ts")))
                } else if session.failed.is_some() {
                    return Reply::error(NOT_FOUND);
                } else {
                    self.advance(&mut state);
                    None
                }
            };
            if let Some(file) = found {
                return match std::fs::read(&file) {
                    Ok(body) => Reply {
                        status: "200 OK",
                        kind: "video/mp2t",
                        body,
                    },
                    Err(_) => Reply::error(NOT_FOUND),
                };
            }
            if Instant::now() > deadline {
                return Reply::error("503 Service Unavailable");
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn stop(&self, id: Option<&str>) {
        let mut state = self.lock();
        if state
            .session
            .as_ref()
            .is_some_and(|s| id.is_none_or(|id| same(&s.id, id)))
        {
            state.session = None;
            state.ended = Some(Instant::now());
            self.advance(&mut state);
            // What just played stays known for a while, for going back to it.
        }
    }

    /// Twice a second. True while there is work or a TV plays.
    fn tend(&self) -> bool {
        let mut state = self.lock();
        if state
            .session
            .as_ref()
            .is_some_and(|s| s.seen.elapsed() > QUIET)
        {
            log::info!("the TV went quiet");
            state.session = None;
            state.ended = Some(Instant::now());
        }
        self.advance(&mut state);
        if state.session.is_none() && state.ended.is_some_and(|at| at.elapsed() > GRACE) {
            state.ended = None;
            state.next = None;
            state.tidy();
        }
        if state.worker.is_some() && state.room_at.is_none_or(|at| at.elapsed() > ROOM_EVERY) {
            state.room_at = Some(Instant::now());
            let free = self.free(&state.root);
            let tight = state.make_room(free);
            let State {
                session,
                worker,
                videos,
                ..
            } = &mut *state;
            if let Some(worker) = worker.as_mut() {
                let far = session.as_ref().is_some_and(|s| {
                    videos
                        .iter()
                        .any(|v| v.id == s.video && s.video == worker.video)
                        && worker.at > s.wanted + AHEAD
                });
                worker.pause(tight && far);
            }
        }
        state.session.is_some() || state.worker.is_some()
    }
}

fn accept(listener: &TcpListener) -> Result<TcpStream, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = stream.set_nonblocking(false);
                return Ok(stream);
            }
            Err(_) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => return Err("the worker did not start".into()),
        }
    }
}

fn run(job: &mut Job, video: &Video, first: u64) -> Result<Worker, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    job.control = listener.local_addr().map_err(|e| e.to_string())?.port();
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut command = Command::new(exe);
    command
        .arg("--upscale-worker")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let text = serde_json::to_string(job).map_err(|e| e.to_string())?;
    if let Some(mut input) = child.stdin.take() {
        input
            .write_all(text.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    let control = match accept(&listener) {
        Ok(control) => control,
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
    };
    let done = Arc::new(AtomicBool::new(false));
    let failed = Arc::new(Mutex::new(None));
    let source = Arc::new(Mutex::new(None));
    if let Some(output) = child.stdout.take() {
        let (done, failed, source) = (done.clone(), failed.clone(), source.clone());
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                match line.split_once(' ') {
                    Some(("log", text)) => log::info!("worker {text}"),
                    Some(("failed", why)) => {
                        if let Ok(mut failed) = failed.lock() {
                            *failed = Some(why.to_owned());
                        }
                    }
                    Some(("source", text)) => {
                        if let Ok(mut source) = source.lock() {
                            *source = Source::read(text);
                        }
                    }
                    _ if line == "done" => done.store(true, Ordering::SeqCst),
                    _ => {}
                }
            }
            // Ended without a word: a crash, or this end let go of it.
            if !done.load(Ordering::SeqCst)
                && let Ok(mut failed) = failed.lock()
            {
                failed.get_or_insert_with(|| "the upscaler stopped".into());
            }
        });
    }
    Ok(Worker {
        child,
        control,
        video: video.id.clone(),
        dir: video.dir.clone(),
        first,
        at: first,
        end: video.gap_end(first),
        started: Instant::now(),
        paused: false,
        done,
        failed,
        source,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn film() -> Rate {
        Rate::new(23.976).unwrap()
    }

    fn video(id: &str, seconds: Option<f64>, have: &[u64]) -> Video {
        Video {
            id: id.into(),
            dir: PathBuf::new(),
            url: String::new(),
            headers: HashMap::new(),
            rate: film(),
            vf: String::new(),
            engine: "e".into(),
            info: Info {
                seconds,
                finish: None,
            },
            have: have.iter().map(|&n| (n, 10)).collect(),
            tries: 0,
        }
    }

    fn state(videos: Vec<Video>, wanted: u64) -> State {
        State {
            session: Some(Session {
                id: "s".into(),
                video: videos[0].id.clone(),
                wanted,
                seen: Instant::now(),
                failed: None,
            }),
            next: videos.get(1).map(|v| v.id.clone()),
            videos,
            ..State::default()
        }
    }

    fn makes(video: &str, piece: u64) -> Plan {
        Plan::Make {
            video: video.into(),
            piece,
        }
    }

    #[test]
    fn rates() {
        let film = Rate::new(23.976).unwrap();
        assert_eq!((film.num, film.den, film.frames), (24000, 1001, 48));
        assert_eq!(Rate::new(24.0).unwrap().num, 24);
        assert!((film.piece() - 2.002).abs() < 1e-9);
        assert_eq!(film.piece_at(13_000.0), 6);
        // Exactly where a piece starts is that piece.
        assert_eq!(film.piece_at(6.0 * 2002.0), 6);
        assert!(Rate::new(59.94).is_none());
        assert!(Rate::new(-1.0).is_none());
    }

    #[test]
    fn presets() {
        let conf = "vf=top\n[upscaler-rtx]\nvf=d3d11vpp\n[upscaler-anime-sd-hd]\nvf=@ai:vapoursynth=a\n[upscaler-anime-4k]\nvf=@ai:vapoursynth=b\n[other]\nvf=vapoursynth=c";
        let pick = |chosen| filter(conf, chosen).unwrap().0;
        assert_eq!(pick(None), "upscaler-anime-4k");
        assert_eq!(pick(Some("upscaler-rtx")), "upscaler-anime-4k");
        assert_eq!(pick(Some("upscaler-anime-sd-hd")), "upscaler-anime-sd-hd");
        assert!(filter("[other]\nvf=vapoursynth=c", None).is_none());
    }

    #[test]
    fn starts_on_a_piece() {
        let rate = Rate::new(23.976).unwrap();
        let made: HashMap<_, _> = options(
            &HashMap::from([("X-A".into(), "b, c".into())]),
            rate,
            "x",
            6,
            Path::new(r"C:\a b"),
        )
        .into_iter()
        .collect();
        assert_eq!(made["start"], "11.991146");
        assert_eq!(made["vf"], "fps=fps=24000/1001,trim=start=11.991146,x");
        assert_eq!(made["http-header-fields"], "%9%X-A: b, c");
        assert!(made["ofopts"].ends_with("start_number=6,hls_segment_filename=%12%C:/a b/%d.ts"));
    }

    #[test]
    fn lists_every_piece() {
        let list = video("a", Some(10.0), &[]).playlist();
        assert_eq!(list.matches("#EXTINF").count(), 5);
        assert!(list.contains("#EXTINF:2.002000,\n3.ts\n#EXTINF:1.992000,\n4.ts"));
    }

    #[test]
    fn knows_its_gaps() {
        let mut v = video("a", Some(20.0), &[0, 1, 4, 5]);
        assert_eq!(v.pieces(), Some(10));
        assert_eq!(
            (v.missing(0), v.missing(4), v.missing(3)),
            (Some(2), Some(6), Some(3))
        );
        assert_eq!((v.gap_end(2), v.gap_end(6)), (4, 10));
        assert_eq!(v.stretches(), [(0, 2), (4, 6)]);
        // The picture ends before the sound does.
        v.info.finish = Some(6);
        assert_eq!(v.missing(4), None);
        assert_eq!(v.stretches(), [(0, 2), (4, 10)]);
        // How long it is isn't known yet.
        assert_eq!(video("b", None, &[0]).missing(0), Some(1));
    }

    #[test]
    fn makes_what_is_needed_first() {
        let all: Vec<u64> = (0..10).collect();
        // From where the TV is, then the gap behind it, then the next episode, then nothing.
        let first = || video("a", Some(20.0), &[0, 1, 4, 5]);
        let next = |have: &[u64]| video("b", Some(20.0), have);
        assert_eq!(state(vec![first(), next(&[])], 4).plan(), makes("a", 6));
        let behind = video("a", Some(20.0), &[0, 5, 6, 7, 8, 9]);
        assert_eq!(state(vec![behind, next(&[])], 5).plan(), makes("a", 1));
        let whole = || video("a", Some(20.0), &all);
        assert_eq!(state(vec![whole(), next(&[0])], 5).plan(), makes("b", 1));
        assert_eq!(state(vec![whole(), next(&all)], 5).plan(), Plan::Rest);
        // The next episode goes on for a moment after the TV stops, then no more.
        let mut stopped = state(vec![whole(), next(&[0])], 5);
        stopped.session = None;
        assert_eq!(stopped.plan(), Plan::Rest);
        stopped.ended = Some(Instant::now());
        assert_eq!(stopped.plan(), makes("b", 1));
    }

    #[test]
    fn makes_room_from_the_oldest() {
        let dir = std::env::temp_dir().join(format!("aio-room-{}", std::process::id()));
        let old = |name: &str, bytes, days: u64| Old {
            dir: dir.join(name),
            bytes,
            used: SystemTime::now() - Duration::from_secs(days * 24 * 3600),
        };
        let mut state = state(vec![video("a", Some(20.0), &[0])], 0);
        state.old = vec![
            old("new", 10 << 30, 1),
            old("older", 10 << 30, 3),
            old("stale", 1, 30),
        ];
        // Plenty of room: only what is long unused goes.
        assert!(!state.make_room(Some(500 << 30)));
        assert_eq!(state.old.len(), 2);
        // 15 GB free where 20 should be.
        assert!(!state.make_room(Some(15 << 30)));
        assert_eq!(state.old.len(), 1);
        assert!(state.old[0].dir.ends_with("new"));
        // Nothing left to remove, so it may only stay a little ahead.
        assert!(state.make_room(Some(0)));
    }

    #[test]
    fn clears_only_its_own() {
        let root = std::env::temp_dir().join(format!("aio-clear-{}", std::process::id()));
        std::fs::create_dir_all(root.join(hash("a"))).unwrap();
        std::fs::create_dir_all(root.join("holiday")).unwrap();
        clear(&root);
        assert!(!root.join(hash("a")).exists() && root.join("holiday").exists());
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(hash("a").len(), 32);
    }

    #[test]
    fn only_from_home() {
        assert!(at_home([192, 168, 1, 5].into()));
        assert!(!at_home([8, 8, 8, 8].into()));
    }
}
