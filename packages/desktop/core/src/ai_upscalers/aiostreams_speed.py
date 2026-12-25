"""Turns AI upscaling off while the app plays faster than normal, with the model kept loaded, and
has the app make a model ready for a new picture size outside its player.

The app sets AIOSTREAMS_SPED_UP in its own process, which mpv and these scripts run in, and
AIOSTREAMS_PLAYER to its process id.
"""
import contextlib
import ctypes
import os
import time
import vapoursynth as vs
import vsmlrt

_read = ctypes.windll.kernel32.GetEnvironmentVariableW


def _in_player():
    value = ctypes.create_unicode_buffer(32)
    return _read("AIOSTREAMS_PLAYER", value, 32) > 0 and value.value == str(os.getpid())


class _NoBuilds:
    """In the player, building a model would stop the video, and the app with it, for minutes."""

    @staticmethod
    def run(*args, **kwargs):
        raise RuntimeError("AIOSTREAMS_NOT_READY")


if _in_player() and vsmlrt.subprocess is not _NoBuilds:
    _trtexec = vsmlrt.trtexec

    def _ready_only(*args, **kwargs):
        try:
            return _trtexec(*args, **kwargs)
        except PermissionError as e:  # being built right now
            raise RuntimeError("AIOSTREAMS_NOT_READY") from e

    vsmlrt.subprocess = _NoBuilds
    vsmlrt.trtexec = _ready_only
elif not _in_player() and not hasattr(vsmlrt, "aiostreams_trtexec"):
    vsmlrt.aiostreams_trtexec = vsmlrt.trtexec

    def _after_others(*args, **kwargs):
        """Another process may be building the same model, as for the player while Compare opens."""
        end = time.monotonic() + 900
        while True:
            try:
                return vsmlrt.aiostreams_trtexec(*args, **kwargs)
            except PermissionError:
                if time.monotonic() > end:
                    raise
                time.sleep(1)

    vsmlrt.trtexec = _after_others


class NotReady(Exception):
    """The engine asked for would have to be built."""


@contextlib.contextmanager
def without_building():
    """Raises NotReady where an engine is not there."""
    before = vsmlrt.subprocess, vsmlrt.trtexec
    trtexec = before[1] if _in_player() else vsmlrt.aiostreams_trtexec

    def ready_only(*args, **kwargs):
        try:
            return trtexec(*args, **kwargs)
        except (PermissionError, RuntimeError) as e:
            raise NotReady from e

    vsmlrt.subprocess, vsmlrt.trtexec = _NoBuilds, ready_only
    try:
        yield
    finally:
        vsmlrt.subprocess, vsmlrt.trtexec = before


def sped_up():
    # Not os.environ, which only knows what was set when Python started.
    return _read("AIOSTREAMS_SPED_UP", None, 0) > 0


def unless_sped_up(up, clip, matrix):
    """`up`, or `clip` plainly resized to match it. Only the one picked does any work."""
    plain = vs.core.resize.Bilinear(clip, up.width, up.height, format=up.format.id,
                                    matrix_in_s=matrix, matrix_s="709")
    return vs.core.std.FrameEval(up, lambda n: plain if sped_up() else up)
