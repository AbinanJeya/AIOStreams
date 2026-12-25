"""Fork only. Stands in for the computer that upscales, as `tv_upscaling.rs` answers a TV. Its "upscaled"
picture is the video with its colours inverted, so a screenshot tells which one plays."""
import json
import math
import re
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# The address the TV sends only leads there from inside the emulator.
VIDEO = "http://127.0.0.1:8080/anime.mkv"
# A second one has its picture in grey, to tell the pick apart.
# The one in between is too slow for the test video, so the menu has to step over it.
UPSCALERS = [{"name": "upscaler-anime-4k", "label": "Anime: inverted", "speeds": {"1280x720": 80.0}},
             {"name": "upscaler-slow", "label": "Live action: slow", "speeds": {"1280x720": 14.0}},
             {"name": "upscaler-grey", "label": "Live action: grey"}]
FRAMES, FPS = 48, 24000 / 1001
PIECE = FRAMES / FPS
videos = {}
# The first upscaler turns out too slow, so that Automatic has to ask for another.
now = {"video": None, "slow": True}
lock = threading.Lock()


def work(video, position_ms=0):
    """Makes the video's pieces from the one `position_ms` is in, unless that is there or soon will be."""
    piece = int(position_ms / 1000 / PIECE + 1e-6)
    if any(first <= piece < to + 4 for first, to in made(video)):
        return
    if video["worker"]:
        video["worker"].kill()
        video["worker"].wait()
    start, folder = max(0, piece * PIECE - 0.5 / FPS), video["dir"]
    video["firsts"].append(piece)
    video["worker"] = subprocess.Popen([
        # The TV is on the same few processors.
        "nice", "-n", "19", "ffmpeg", "-threads", "1", "-loglevel", "error", "-copyts", "-ss", f"{start:.6f}", "-i", VIDEO, "-an", "-sn",
        "-vf", "fps=24000/1001," + ("hue=s=0" if video["upscaler"] in ("upscaler-grey", "auto-live") else "negate"), "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-crf", "30", "-pix_fmt", "yuv420p",
        "-g", str(FRAMES), "-keyint_min", str(FRAMES), "-sc_threshold", "0", "-bf", "0", "-muxdelay", "0",
        "-muxpreload", "0", "-f", "hls", "-hls_time", f"{PIECE - 0.1:.3f}", "-hls_list_size", "0", "-hls_flags",
        "temp_file", "-start_number", str(piece), "-hls_segment_filename", f"{folder}/%d.ts", f"{folder}/{piece}.m3u8"])


def made(video):
    """The stretches of pieces there are."""
    found = []
    for first in sorted(video["firsts"]):
        to = first
        while Path(video["dir"], f"{to}.ts").is_file():
            to += 1
        found.append((first, to))
    return found


def video_for(key, upscaler="auto"):
    return videos.setdefault((key, upscaler), {"key": key, "upscaler": upscaler, "worker": None, "dir": tempfile.mkdtemp(), "firsts": [], "duration": None})


class Handler(BaseHTTPRequestHandler):
    def answer(self, body, status=200, kind="application/json"):
        body = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def play(self, video):
        now["video"] = video
        self.answer({"session": "test", "pieceMs": PIECE * 1000, "durationMs": video["duration"], "upscalers": UPSCALERS,
                     "upscaler": UPSCALERS[2 if "grey" in video["upscaler"] or "live" in video["upscaler"] else 0]["label"]})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or "{}")
        with lock:
            if self.path == "/pair":
                right = body["code"] == "424242"
                return self.answer({"token": "made-up", "name": "Test PC"} if right else {}, 200 if right else 403)
            if self.path == "/early":
                print(self.path, json.dumps(body), flush=True)
                video = video_for(body["key"], body["upscaler"])
                video["duration"] = 240000
                work(video, body["positionMs"])
                return self.answer({})
            if self.path in ("/start", "/resume"):
                if self.headers.get("Authorization") != "Bearer made-up":
                    return self.answer({}, 403)
                print(self.path, json.dumps(body), flush=True)
                if self.path == "/resume":
                    video = videos.get((body["key"], body["upscaler"]))
                    if not video or not video["duration"] or sum(to - first for first, to in made(video)) < 4:
                        return self.answer({"error": "not ready"})
                    return self.play(video)
                video = video_for(body["key"], body["upscaler"])
                video["duration"] = body["durationMs"]
                work(video, body["positionMs"])
                return self.play(video)
            if self.path == "/s/test/next":
                print(self.path, json.dumps(body), flush=True)
                video = video_for(body["key"], now["video"]["upscaler"])
                video["duration"] = now["video"]["duration"]
                # As while a hard drive wakes, which the TV has to put up with.
                time.sleep(7)
                work(video)
            if self.path == "/s/test/seek":
                work(now["video"], body["positionMs"])
            self.answer({})

    def do_GET(self):
        if self.path == "/paired":
            return self.answer({"name": "Test PC", "upscalers": UPSCALERS})
        if self.path == "/s/test/state":
            with lock:
                ready = [[first * PIECE * 1000, to * PIECE * 1000] for first, to in made(now["video"]) if to > first]
                slow, now["slow"] = now["slow"], False
            return self.answer({"failed": "Test PC is too slow for it with this video" if slow else None, "slow": slow, "building": False, "ready": ready})
        if self.path == "/s/test/list.m3u8":
            total = now["video"]["duration"] / 1000
            lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-PLAYLIST-TYPE:VOD", f"#EXT-X-TARGETDURATION:{math.ceil(PIECE)}",
                     "#EXT-X-INDEPENDENT-SEGMENTS"]
            for n in range(math.ceil(total / PIECE)):
                lines += [f"#EXTINF:{max(0.001, min(PIECE, total - n * PIECE)):.6f},", f"{n}.ts"]
            return self.answer("\n".join([*lines, "#EXT-X-ENDLIST", ""]).encode(), kind="application/vnd.apple.mpegurl")
        piece = re.fullmatch(r"/s/test/(\d+)\.ts", self.path)
        if piece:
            for _ in range(200):
                file = Path(now["video"]["dir"], f"{piece[1]}.ts")
                if file.is_file():
                    return self.answer(file.read_bytes(), kind="video/mp2t")
                time.sleep(0.1)
        self.answer({}, 404)

    def log_message(self, format, *args):
        print(f"{time.strftime('%T')} {self.command} {self.path}", flush=True)


ThreadingHTTPServer(("0.0.0.0", 47610), Handler).serve_forever()
