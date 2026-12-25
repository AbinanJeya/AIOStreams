# Uses aiostreams_speed, through aiostreams_ai.
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from aiostreams_ai import ANIME_HD, ANIME_SD, core, load, output, run, to_rgb

load()
matrix = "170m" if video_in.height <= 576 else "709"
rgb = to_rgb(video_in, matrix)
if video_in.height <= 576:  # A DVD's lines are cleaned up first.
    rgb = core.std.Expr(run(rgb, ANIME_SD, 2), "x 0 max 1 min")
output(run(rgb, ANIME_HD, 2), video_in, matrix)
