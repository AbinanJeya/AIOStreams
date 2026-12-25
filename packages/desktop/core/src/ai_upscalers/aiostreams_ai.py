"""What the upscaling scripts beside this share. Every path is relative to this folder."""
import os
import sys

import vapoursynth as vs

HERE = os.path.dirname(os.path.abspath(__file__))
core = vs.core
sys.path.insert(0, os.path.join(HERE, "vsmlrt"))


def load():
    """For each script too, as Python keeps this module but every video has a core of its own."""
    if not hasattr(core, "trt"):
        core.std.LoadPlugin(os.path.join(HERE, "vsmlrt", "vstrt.dll"))


load()  # vsmlrt looks for it when it is imported.

from aiostreams_speed import unless_sped_up  # noqa: E402
from vsmlrt import Backend, inference  # noqa: E402


def to_rgb(clip, matrix):
    rgb = core.resize.Bicubic(clip, format=vs.RGBH, matrix_in_s=matrix)
    # The models' authors ask for no values out of range.
    return core.std.Expr(rgb, "x 0 max 1 min")


def run(rgb, model, streams):
    backend = Backend.TRT(fp16=True, num_streams=streams,
                          engine_folder=os.path.join(HERE, "engines"))
    return inference(rgb, os.path.join(HERE, "models", model), backend=backend)


def output(rgb, video, matrix):
    # 4:4:4 would be too much data to pass on at twice the size.
    up = core.resize.Bicubic(rgb, format=vs.YUV420P10, matrix_s="709")
    unless_sped_up(up, video, matrix).set_output()
