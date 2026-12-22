//! Fork: upscales video for the TV app. A process of its own (`--upscale-server`) answers paired TVs
//! on the home network; for what a TV plays it runs a worker (`--upscale-worker`), libmpv with one of
//! mpv.conf's `[upscaler-*]` AI presets encoding to HLS pieces. Every piece holds the same number of
//! frames and keeps the video's own times, so a worker started anywhere makes the same pieces.
//! Only the picture is sent: the TV plays the file's own sound and subtitles.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::mpv::{Event, Mpv};

pub const PORT: u16 = 47610;
/// What a TV broadcasts to find computers.
const HELLO: &[u8] = b"aiostreams-upscaling?";
/// The longest a TV has to enter the code, and how many wrong ones end it.
const CODE_LIFE: Duration = Duration::from_secs(600);
const CODE_TRIES: usize = 5;
const PIECE_SECONDS: f64 = 2.0;
/// Pieces made ahead of the last one asked for, and kept behind it.
const AHEAD: u64 = 25;
const BEHIND: u64 = 15;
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
    url: String,
    #[serde(default)]
    headers: HashMap<String, String>,
    position_ms: f64,
    duration_ms: f64,
    frame_rate: f64,
    width: u64,
    height: u64,
}

/// `%n%` quotes the next `n` bytes in mpv's lists.
fn quoted(value: &str) -> String {
    format!("%{}%{value}", value.len())
}

/// What the worker gives mpv to make pieces from `piece` on into `dir`.
fn options(start: &Start, rate: Rate, vf: &str, piece: u64, dir: &Path) -> Vec<(String, String)> {
    let path = |name: &str| dir.join(name).to_string_lossy().replace('\\', "/");
    // Half a frame early, so rounded times still start on the piece's first frame.
    let from = (piece as f64 * rate.piece() - 0.5 / rate.fps()).max(0.0);
    let headers: Vec<String> = start
        .headers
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
        ("hr-seek", "yes".into()),
        ("start", format!("{from:.6}")),
        (
            "stream-lavf-o",
            "reconnect=1,reconnect_streamed=1,reconnect_delay_max=15".into(),
        ),
        ("http-header-fields", headers.join(",")),
        ("vf", format!("fps=fps={}/{},{vf}", rate.num, rate.den)),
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
        ("o", path("list.m3u8")),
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

struct Worker {
    child: Child,
    control: TcpStream,
    dir: PathBuf,
    first: u64,
    started: Instant,
    paused: bool,
    /// Every piece it will make is there.
    done: Arc<AtomicBool>,
    failed: Arc<Mutex<Option<String>>>,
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

    /// The first piece it hasn't made, whether or not earlier ones were dropped.
    fn next(&self, dropped: u64) -> u64 {
        let mut n = self.first.max(dropped);
        while self.dir.join(format!("{n}.ts")).is_file() {
            n += 1;
        }
        n
    }

    fn end(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct Session {
    id: String,
    start: Start,
    rate: Rate,
    vf: String,
    /// The picture size and filter an AI engine is built for.
    engine: String,
    worker: Option<Worker>,
    /// The piece the TV last asked for or skipped to.
    wanted: u64,
    /// Pieces before this one are deleted.
    dropped: u64,
    seen: Instant,
    failed: Option<String>,
}

impl Session {
    fn pieces(&self) -> u64 {
        (self.start.duration_ms / 1000.0 / self.rate.piece())
            .ceil()
            .max(1.0) as u64
    }

    fn playlist(&self) -> String {
        let piece = self.rate.piece();
        let total = self.start.duration_ms / 1000.0;
        let mut text = format!(
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:{}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-INDEPENDENT-SEGMENTS\n",
            piece.ceil()
        );
        for n in 0..self.pieces() {
            let length = (total - n as f64 * piece).clamp(0.001, piece);
            text += &format!("#EXTINF:{length:.6},\n{n}.ts\n");
        }
        text + "#EXT-X-ENDLIST\n"
    }
}

#[derive(Default)]
struct State {
    session: Option<Session>,
    /// A worker let go of while its AI engine was still being built, which it may finish.
    building: Option<(String, Worker)>,
    /// Engines that have worked before, so their workers can be ended at any time.
    built: HashSet<String>,
    next_dir: u64,
}

impl State {
    /// Ends the session's worker, or leaves it to finish an engine nobody would otherwise get.
    fn release_worker(&mut self) {
        let Some(session) = self.session.as_mut() else {
            return;
        };
        let Some(worker) = session.worker.take() else {
            return;
        };
        let fresh = worker.next(0) == worker.first && worker.failure().is_none();
        if fresh && !self.built.contains(&session.engine) && self.building.is_none() {
            self.building = Some((session.engine.clone(), worker));
        } else {
            worker.end();
        }
    }
}

pub struct Setup {
    pub store: Store,
    pub mpv_conf: PathBuf,
    pub library: PathBuf,
    pub cache: PathBuf,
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
    let listener = TcpListener::bind((setup.bind, PORT)).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_dir_all(&setup.cache);
    std::fs::create_dir_all(&setup.cache).map_err(|e| e.to_string())?;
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
    log::info!("upscaling for TVs on port {PORT}");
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
    server.stop(None);
    if let Some((_, worker)) = server.lock().building.take() {
        worker.end();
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
        let Ok(socket) = UdpSocket::bind((self.setup.bind, PORT)) else {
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
        json!({ "name": self.setup.name, "port": PORT, "version": self.setup.version })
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
            ("GET", ["paired"]) | ("POST", ["start"]) => Reply::error(FORBIDDEN),
            // A session's id is as secret as the token, so the player needs no header.
            ("GET", ["s", id, "list.m3u8"]) => self.with(id, |s| Reply {
                status: "200 OK",
                kind: "application/vnd.apple.mpegurl",
                body: s.playlist().into_bytes(),
            }),
            ("GET", ["s", id, "state"]) => self.report(id),
            ("POST", ["s", id, "seek"]) => match body()["positionMs"].as_f64() {
                Some(ms) => self.seek(id, ms),
                None => Reply::error(BAD),
            },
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

    fn with(&self, id: &str, answer: impl FnOnce(&mut Session) -> Reply) -> Reply {
        let mut state = self.lock();
        match state.session.as_mut().filter(|s| same(&s.id, id)) {
            Some(session) => {
                session.seen = Instant::now();
                answer(session)
            }
            None => Reply::error(NOT_FOUND),
        }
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
        let Ok(id) = secret() else {
            return no("no randomness");
        };
        log::info!(
            "start {}x{} at {:.3} fps with {preset}",
            start.width,
            start.height,
            rate.fps()
        );
        self.stop(None);
        let mut state = self.lock();
        let wanted = rate.piece_at(start.position_ms);
        state.session = Some(Session {
            id: id.clone(),
            engine: format!("{}x{} {vf}", start.width, start.height),
            start,
            rate,
            vf,
            worker: None,
            wanted,
            dropped: 0,
            seen: Instant::now(),
            failed: None,
        });
        self.spawn(&mut state);
        Reply::json(json!({
            "session": id,
            "pieceMs": rate.piece() * 1000.0,
        }))
    }

    /// Starts a worker at the piece wanted, unless another is still building an engine.
    fn spawn(&self, state: &mut State) {
        if state.building.is_some() {
            return;
        }
        state.next_dir += 1;
        let dir = self.setup.cache.join(state.next_dir.to_string());
        let Some(session) = state.session.as_mut() else {
            return;
        };
        let first = session.wanted.min(session.pieces() - 1);
        let mut job = Job {
            library: self.setup.library.clone(),
            url: session.start.url.clone(),
            options: options(&session.start, session.rate, &session.vf, first, &dir),
            control: 0,
        };
        session.dropped = session.dropped.min(first);
        match run(&mut job, dir, first) {
            Ok(worker) => session.worker = Some(worker),
            Err(e) => {
                log::warn!("worker: {e}");
                session.failed = Some(e);
            }
        }
    }

    fn restart(&self, state: &mut State, piece: u64) {
        if let Some(session) = state.session.as_mut() {
            session.wanted = piece;
        }
        state.release_worker();
        self.spawn(state);
    }

    fn seek(&self, id: &str, ms: f64) -> Reply {
        let mut state = self.lock();
        let Some(session) = state.session.as_mut().filter(|s| same(&s.id, id)) else {
            return Reply::error(NOT_FOUND);
        };
        session.seen = Instant::now();
        let piece = session.rate.piece_at(ms).min(session.pieces() - 1);
        session.wanted = piece;
        if !reaches(session, piece) {
            self.restart(&mut state, piece);
        }
        Reply::json(json!({}))
    }

    /// Which stretch is ready, from the piece wanted on.
    fn report(&self, id: &str) -> Reply {
        let mut state = self.lock();
        let building = state.building.is_some();
        let built = state
            .session
            .as_ref()
            .is_some_and(|s| state.built.contains(&s.engine));
        let Some(session) = state.session.as_mut().filter(|s| same(&s.id, id)) else {
            return Reply::error(NOT_FOUND);
        };
        session.seen = Instant::now();
        let piece = session.rate.piece() * 1000.0;
        let from = session
            .worker
            .as_ref()
            .map(|w| w.first.max(session.dropped));
        let to = session.worker.as_ref().map(|w| w.next(session.dropped));
        let made = from.zip(to).filter(|(from, to)| to > from);
        Reply::json(json!({
            "failed": session.failed,
            "building": building || (made.is_none() && !built),
            "fromMs": made.map(|(from, _)| from as f64 * piece),
            "toMs": made.map(|(_, to)| to as f64 * piece),
        }))
    }

    fn piece(&self, id: &str, n: u64) -> Reply {
        let deadline = Instant::now() + PIECE_WAIT;
        let mut asked = false;
        loop {
            let found = {
                let mut state = self.lock();
                let Some(session) = state.session.as_mut().filter(|s| same(&s.id, id)) else {
                    return Reply::error(NOT_FOUND);
                };
                session.seen = Instant::now();
                if session.failed.is_some() || n >= session.pieces() {
                    return Reply::error(NOT_FOUND);
                }
                if !asked {
                    asked = true;
                    session.wanted = n;
                }
                let worker = session.worker.as_ref();
                let file = worker
                    .map(|w| w.dir.join(format!("{n}.ts")))
                    .filter(|f| f.is_file());
                let ended = worker.is_some_and(|w| w.done.load(Ordering::SeqCst) && n >= w.first);
                if file.is_none() && ended {
                    // Sound that goes on after the picture.
                    return Reply {
                        status: "200 OK",
                        kind: "video/mp2t",
                        body: Vec::new(),
                    };
                }
                if file.is_none() && !reaches(session, n) {
                    self.restart(&mut state, n);
                }
                file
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
            state.release_worker();
            state.session = None;
        }
    }

    /// Twice a second: holds and drops pieces, and notices what ended. True while a TV plays.
    fn tend(&self) -> bool {
        let mut state = self.lock();
        let state = &mut *state;
        if let Some((engine, worker)) = state.building.take() {
            let made = worker.next(0) > worker.first;
            let over = worker.failure().is_some() || worker.started.elapsed() > BUILD_LIMIT;
            if made || over {
                log::info!(
                    "engine for {engine}: {}",
                    if made { "built" } else { "gave up" }
                );
                if made {
                    self.note_built(&mut state.built, engine);
                }
                worker.end();
                if state.session.as_ref().is_some_and(|s| s.worker.is_none()) {
                    self.spawn(state);
                }
            } else {
                state.building = Some((engine, worker));
            }
        }
        if state
            .session
            .as_ref()
            .is_some_and(|s| s.seen.elapsed() > QUIET)
        {
            log::info!("the TV went quiet");
            state.release_worker();
            state.session = None;
        }
        let Some(session) = state.session.as_mut() else {
            return state.building.is_some();
        };
        let Some(worker) = session.worker.as_mut() else {
            return true;
        };
        if session.failed.is_none()
            && let Some(e) = worker.failure()
        {
            log::warn!("worker: {e}");
            session.failed = Some(e);
        }
        let next = worker.next(session.dropped);
        if next > worker.first && !state.built.contains(&session.engine) {
            self.note_built(&mut state.built, session.engine.clone());
        }
        // Only while playing back what this worker makes.
        if session.wanted >= worker.first {
            let ahead = next.saturating_sub(session.wanted);
            if ahead >= AHEAD {
                worker.pause(true);
            } else if ahead < AHEAD - 5 {
                worker.pause(false);
            }
            let keep = session.wanted.saturating_sub(BEHIND).min(next);
            for n in session.dropped.max(worker.first)..keep {
                let _ = std::fs::remove_file(worker.dir.join(format!("{n}.ts")));
            }
            session.dropped = session.dropped.max(keep);
        }
        true
    }

    fn note_built(&self, built: &mut HashSet<String>, engine: String) {
        built.insert(engine);
        if let Err(e) = self.setup.store.write("engines.json", built) {
            log::warn!("engines: {e}");
        }
    }
}

/// Whether the session's worker has or soon makes `piece`.
fn reaches(session: &Session, piece: u64) -> bool {
    let Some(worker) = &session.worker else {
        // One starts once the engine being built is done.
        return true;
    };
    piece >= worker.first.max(session.dropped) && piece <= worker.next(session.dropped) + NEAR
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

fn run(job: &mut Job, dir: PathBuf, first: u64) -> Result<Worker, String> {
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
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
    if let Some(output) = child.stdout.take() {
        let (done, failed) = (done.clone(), failed.clone());
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                match line.split_once(' ') {
                    Some(("log", text)) => log::info!("worker {text}"),
                    Some(("failed", why)) => {
                        if let Ok(mut failed) = failed.lock() {
                            *failed = Some(why.to_owned());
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
        dir,
        first,
        started: Instant::now(),
        paused: false,
        done,
        failed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start() -> Start {
        Start {
            url: "http://host/a.mkv".into(),
            headers: HashMap::from([("X-A".into(), "b, c".into())]),
            position_ms: 13_000.0,
            duration_ms: 10_000.0,
            frame_rate: 23.976,
            width: 1920,
            height: 1080,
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
        let made: HashMap<_, _> = options(&start(), rate, "x", 6, Path::new(r"C:\a b"))
            .into_iter()
            .collect();
        assert_eq!(made["start"], "11.991146");
        assert_eq!(made["http-header-fields"], "%9%X-A: b, c");
        assert!(made["ofopts"].ends_with("start_number=6,hls_segment_filename=%12%C:/a b/%d.ts"));
    }

    #[test]
    fn lists_every_piece() {
        let start = start();
        let session = Session {
            id: "a".into(),
            rate: Rate::new(start.frame_rate).unwrap(),
            start,
            vf: String::new(),
            engine: String::new(),
            worker: None,
            wanted: 0,
            dropped: 0,
            seen: Instant::now(),
            failed: None,
        };
        let list = session.playlist();
        assert_eq!(list.matches("#EXTINF").count(), 5);
        assert!(list.contains("#EXTINF:2.002000,\n3.ts\n#EXTINF:1.992000,\n4.ts"));
    }

    #[test]
    fn only_from_home() {
        assert!(at_home([192, 168, 1, 5].into()));
        assert!(!at_home([8, 8, 8, 8].into()));
    }
}
