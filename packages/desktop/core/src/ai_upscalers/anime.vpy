# Uses aiostreams_speed, through aiostreams_ai.
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from aiostreams_ai import core, load, output, run, to_rgb

load()
SD = "2x_AnimeJaNai_SD_V1beta34_Compact_1x3xHxW_dyn-HW_strong_fp16_op21_dynamo.onnx"
HD = "2x_AnimeJaNai_HD_V3.1_Balanced_SPANF3_b8f64_unshuffle_fp16.onnx"

matrix = "170m" if video_in.height <= 576 else "709"
rgb = to_rgb(video_in, matrix)
if video_in.height <= 576:  # A DVD's lines are cleaned up first.
    rgb = core.std.Expr(run(rgb, SD, 2), "x 0 max 1 min")
output(run(rgb, HD, 2), video_in, matrix)
