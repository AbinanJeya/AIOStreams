"""Fork only. Stands in for the computer that upscales, as `tv_upscaling.rs` answers a TV. Its "upscaled"
picture is the video with its colours inverted, so a screenshot tells which one plays."""
import json
import math
import re
import shutil
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# The address the TV sends only leads there from inside the emulator.
VIDEO = "http://127.0.0.1:8080/anime.mkv"
FRAMES, FPS = 48, 24000 / 1001
PIECE = FRAMES / FPS
now = {"worker": None, "dir": None, "first": 0, "asked": None}
lock = threading.Lock()


def work(position_ms):
    """Makes pieces from the one `position_ms` is in."""
    first = int(position_ms / 1000 / PIECE + 1e-6)
    if now["worker"]:
        now["worker"].kill()
        now["worker"].wait()
        shutil.rmtree(now["dir"], ignore_errors=True)
    folder = tempfile.mkdtemp()
    start = max(0, first * PIECE - 0.5 / FPS)
    now.update(first=first, dir=folder, worker=subprocess.Popen([
        "ffmpeg", "-loglevel", "error", "-copyts", "-ss", f"{start:.6f}", "-i", VIDEO, "-an", "-sn",
        "-vf", "fps=24000/1001,negate", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-pix_fmt", "yuv420p",
        "-g", str(FRAMES), "-keyint_min", str(FRAMES), "-sc_threshold", "0", "-bf", "0", "-muxdelay", "0",
        "-muxpreload", "0", "-f", "hls", "-hls_time", f"{PIECE - 0.1:.3f}", "-hls_list_size", "0", "-hls_flags",
        "temp_file", "-start_number", str(first), "-hls_segment_filename", f"{folder}/%d.ts", f"{folder}/list.m3u8"]))


def made():
    n = now["first"]
    while Path(now["dir"], f"{n}.ts").is_file():
        n += 1
    return n


class Handler(BaseHTTPRequestHandler):
    def answer(self, body, status=200, kind="application/json"):
        body = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or "{}")
        with lock:
            if self.path == "/pair":
                right = body["code"] == "424242"
                return self.answer({"token": "made-up", "name": "Test PC"} if right else {}, 200 if right else 403)
            if self.path == "/start":
                if self.headers.get("Authorization") != "Bearer made-up":
                    return self.answer({}, 403)
                print(json.dumps(body), flush=True)
                now["asked"] = body
                work(body["positionMs"])
                return self.answer({"session": "test", "pieceMs": PIECE * 1000})
            if self.path == "/s/test/seek":
                if not now["first"] * PIECE <= body["positionMs"] / 1000 < (made() + 4) * PIECE:
                    work(body["positionMs"])
            self.answer({})

    def do_GET(self):
        if self.path == "/s/test/state":
            with lock:
                first, to = now["first"], made()
            return self.answer({"failed": None, "building": False, "fromMs": first * PIECE * 1000 if to > first else None,
                                "toMs": to * PIECE * 1000 if to > first else None})
        if self.path == "/s/test/list.m3u8":
            total = now["asked"]["durationMs"] / 1000
            lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-PLAYLIST-TYPE:VOD", f"#EXT-X-TARGETDURATION:{math.ceil(PIECE)}",
                     "#EXT-X-INDEPENDENT-SEGMENTS"]
            for n in range(math.ceil(total / PIECE)):
                lines += [f"#EXTINF:{max(0.001, min(PIECE, total - n * PIECE)):.6f},", f"{n}.ts"]
            return self.answer("\n".join([*lines, "#EXT-X-ENDLIST", ""]).encode(), kind="application/vnd.apple.mpegurl")
        piece = re.fullmatch(r"/s/test/(\d+)\.ts", self.path)
        if piece:
            for _ in range(200):
                file = Path(now["dir"], f"{piece[1]}.ts")
                if file.is_file():
                    return self.answer(file.read_bytes(), kind="video/mp2t")
                time.sleep(0.1)
        self.answer({}, 404)

    def log_message(self, format, *args):
        print(f"{time.strftime('%T')} {self.command} {self.path}", flush=True)


ThreadingHTTPServer(("0.0.0.0", 47610), Handler).serve_forever()
