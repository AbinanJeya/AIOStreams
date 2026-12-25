# Uses aiostreams_speed, through aiostreams_ai.
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from aiostreams_ai import core, load, output, run, to_rgb

load()
# Movies marked as interlaced though they are not can't be shrunk to 810 lines.
video_in = core.std.SetFieldBased(video_in, 0)
clip = video_in
if clip.height * clip.width > 1280 * 800:  # 1080p: three quarters in, doubled to one and a half.
    w, h = (round(n * 0.375) * 2 for n in (clip.width, clip.height))
    clip = core.resize.Spline36(clip, w, h)
matrix = "470bg" if clip.height <= 576 else "709"
rgb = to_rgb(clip, matrix)
output(run(rgb, "2xLiveActionV1_SPAN_490000.onnx", 3), video_in, "470bg" if video_in.height <= 576 else "709")
