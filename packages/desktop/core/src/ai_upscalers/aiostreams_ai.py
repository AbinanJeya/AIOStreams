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

from aiostreams_speed import NotReady, unless_sped_up, without_building  # noqa: E402
import vsmlrt  # noqa: E402
from vsmlrt import Backend, inference  # noqa: E402


ANIME_SD = "2x_AnimeJaNai_SD_V1beta34_Compact_1x3xHxW_dyn-HW_strong_fp16_op21_dynamo.onnx"
ANIME_HD = "2x_AnimeJaNai_HD_V3.1_Balanced_SPANF3_b8f64_unshuffle_fp16.onnx"
MOVIES_DVD = "2xLiveActionHeavy_ESRGAN_lite_f16.onnx"
MOVIES_HD = "2xLiveActionV1_SPAN_490000.onnx"

# An engine takes one picture size, and building it takes minutes, so videos share these few. The
# app has them built ahead (prepare.py), in this order. Closest together where the model is slow.
SIZES = [
    (ANIME_HD, 1920, 1080),
    (ANIME_HD, 1280, 720),
    (MOVIES_DVD, 720, 480),
    (MOVIES_DVD, 1280, 720),
    (ANIME_SD, 864, 480),
    (ANIME_HD, 1440, 1080),
    (MOVIES_DVD, 768, 576),
    (ANIME_HD, 1920, 816),
    (MOVIES_DVD, 1280, 544),
    (MOVIES_DVD, 864, 480),
    (MOVIES_HD, 1440, 810),
    (MOVIES_HD, 1440, 616),
    (MOVIES_HD, 1080, 810),
    (ANIME_SD, 1024, 576),
    (MOVIES_DVD, 1024, 576),
    (ANIME_HD, 2048, 1152),
    (MOVIES_HD, 1024, 576),
]


def to_rgb(clip, matrix):
    rgb = core.resize.Bicubic(clip, format=vs.RGBH, matrix_in_s=matrix)
    # The models' authors ask for no values out of range.
    return core.std.Expr(rgb, "x 0 max 1 min")


def run(rgb, model, streams):
    fit = [(w, h) for m, w, h in SIZES if m == model and w >= rgb.width and h >= rgb.height]
    # One larger than all of them gets an engine of its own.
    fit = sorted(fit, key=area) or [(rgb.width, rgb.height)]
    for size in fit:
        # Too slow for it, soonest with the slowest model.
        if area(size) > area(fit[0]) * (1.25 if model == MOVIES_DVD else 1.5):
            break
        try:
            with without_building():
                return run_at(rgb, model, streams, *size)
        except NotReady:
            pass
    return run_at(rgb, model, streams, *fit[0])


def area(size):
    return size[0] * size[1]


def run_at(rgb, model, streams, w, h):
    right, bottom = w - rgb.width, h - rgb.height
    # Mirrored past these edges, which come off again below. An engine takes one format too, and what
    # another model made has twice the bits.
    rgb = core.resize.Point(rgb, w, h, format=vs.RGBH, src_width=w, src_height=h)
    backend = Backend.TRT(fp16=True, num_streams=streams,
                          engine_folder=os.path.join(HERE, "engines"))
    up = inference(rgb, os.path.join(HERE, "models", model), backend=backend)
    return core.std.Crop(up, right=2 * right, bottom=2 * bottom)


def output(rgb, video, matrix):
    # 4:4:4 would be too much data to pass on at twice the size.
    up = core.resize.Bicubic(rgb, format=vs.YUV420P10, matrix_s="709")
    unless_sped_up(up, video, matrix).set_output()
