# Uses aiostreams_speed, through aiostreams_ai.
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from aiostreams_ai import load, output, run, to_rgb

load()
matrix = "470bg" if video_in.height <= 576 else "709"
rgb = to_rgb(video_in, matrix)
output(run(rgb, "2xLiveActionHeavy_ESRGAN_lite_f16.onnx", 3), video_in, matrix)
