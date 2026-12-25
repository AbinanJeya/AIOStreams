"""Builds the engines for the usual picture sizes, one at a time, run by the app beside its player.

Says `sizes <done> <all>` where any is missing and after each, and `next` before each, which it
starts on once told `go`. `stop` ends it, to be asked about again, and the end of the input, as when the app closes, ends everything.
"""
import os
import queue
import subprocess
import sys
import threading

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from aiostreams_ai import SIZES, core, run_at, vs, vsmlrt

going = queue.Queue()
stopped = threading.Event()
lock = threading.Lock()
building = None
counting = True


class Built(Exception):
    """Instead of loading it."""


class Missing(Exception):
    pass


class Builder:
    @staticmethod
    def run(args, env, **kwargs):
        global building
        if counting:
            raise Missing
        print("next", flush=True)
        going.get()
        with lock:
            if stopped.is_set():
                raise subprocess.CalledProcessError(1, args)
            building = subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        code = building.wait()
        if code:
            raise subprocess.CalledProcessError(code, args)
        return subprocess.CompletedProcess(args, code)


def listen():
    for line in sys.stdin:
        if line.strip() == "go":
            stopped.clear()
            going.put(None)
        else:
            stop()
    stop()
    os._exit(0)


def stop():
    with lock:
        stopped.set()
        if building:
            building.kill()


def build(model, width, height):
    """Whether it is there now."""
    clip = core.std.BlankClip(width=width, height=height, format=vs.RGBH, length=1)
    try:
        run_at(clip, model, 1, width, height)
    except Built:
        return True
    except (Missing, PermissionError):  # The latter where the player is having it built.
        return False
    except subprocess.CalledProcessError as e:
        print(f"{model} {width}x{height}: {e.returncode}", flush=True)
        return not stopped.is_set()  # One that can't be built is left out.


_trtexec = vsmlrt.trtexec


def only_build(*args, **kwargs):
    # The other one waits for what another process builds.
    trtexec = vsmlrt.aiostreams_trtexec if counting else _trtexec
    raise Built(trtexec(*args, **kwargs))


vsmlrt.subprocess = Builder
vsmlrt.trtexec = only_build
threading.Thread(target=listen, daemon=True).start()
missing = [size for size in SIZES if not build(*size)]
counting = False
for n, size in enumerate(missing):
    print("sizes", len(SIZES) - len(missing) + n, len(SIZES), flush=True)
    while not build(*size):
        pass
