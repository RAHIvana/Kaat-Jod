"""Thin wrappers around ffmpeg / ffprobe, plus hardware-encoder detection."""
import json
import os
import shutil
import subprocess
import sys
import threading

NOWIN = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW: no console flashes under pythonw


def _find(name):
    """The FFmpeg that ships with the installed app (an ffmpeg folder next to it) wins over one on the PATH."""
    exe = name + (".exe" if os.name == "nt" else "")
    if getattr(sys, "frozen", False):
        home = os.path.dirname(sys.executable)
    else:
        home = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    for d in (os.path.join(home, "ffmpeg"), home):
        p = os.path.join(d, exe)
        if os.path.isfile(p):
            return p
    return shutil.which(name) or name


FFMPEG = _find("ffmpeg")
FFPROBE = _find("ffprobe")


class Cancelled(Exception):
    pass


class FFError(RuntimeError):
    pass


def probe_json(path, *args):
    r = subprocess.run([FFPROBE, "-v", "error", *args, "-of", "json", path],
                       capture_output=True, text=True, creationflags=NOWIN)
    if r.returncode:
        raise FFError(r.stderr.strip()[-2000:] or "ffprobe failed")
    return json.loads(r.stdout or "{}")


def probe_text(path, *args):
    r = subprocess.run([FFPROBE, "-v", "error", *args, path], capture_output=True, text=True, creationflags=NOWIN)
    if r.returncode:
        raise FFError(r.stderr.strip()[-2000:] or "ffprobe failed")
    return r.stdout


def ffmpeg(args, job=None, duration=None, on_progress=None, loglevel="error"):
    """Run ffmpeg. Reports progress (0..1) when duration is given; honours job.cancelled. Returns stderr."""
    cmd = [FFMPEG, "-hide_banner", "-nostdin", "-y", "-v", loglevel, "-progress", "pipe:1", "-nostats", *args]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                         encoding="utf-8", errors="replace", creationflags=NOWIN)
    if job is not None:
        job.proc = p
    err = []
    t = threading.Thread(target=lambda: err.append(p.stderr.read()), daemon=True)
    t.start()
    for line in p.stdout:
        if job is not None and job.cancelled:
            p.kill()
            break
        if on_progress and duration and line.startswith("out_time_us="):
            try:
                on_progress(max(0.0, min(1.0, int(line.split("=", 1)[1]) / 1e6 / duration)))
            except ValueError:
                pass
    p.wait()
    t.join()
    if job is not None:
        job.proc = None
        if job.cancelled:
            raise Cancelled()
    stderr = "".join(err)
    if p.returncode:
        raise FFError(stderr.strip()[-2000:] or f"ffmpeg exited with {p.returncode}")
    return stderr


def ffmpeg_pipe(args):
    """Start ffmpeg writing raw data to stdout (caller reads p.stdout)."""
    return subprocess.Popen([FFMPEG, "-hide_banner", "-nostdin", "-v", "error", *args],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=NOWIN)


def version():
    try:
        r = subprocess.run([FFMPEG, "-version"], capture_output=True, text=True, creationflags=NOWIN)
        return r.stdout.split("\n", 1)[0].split(" ")[2]
    except Exception:
        return "not found"


# ---------- encoders ----------
_enc_ok = {}
_enc_lock = threading.Lock()


# Graphics-card encoders, best first: NVIDIA, AMD, Intel. The CPU encoder is always the last resort.
HW_KINDS = {"nvenc": "NVIDIA NVENC", "amf": "AMD AMF", "qsv": "Intel Quick Sync"}
ENCODERS = {"h264": ["h264_nvenc", "h264_amf", "h264_qsv", "libx264"], "hevc": ["hevc_nvenc", "hevc_amf", "hevc_qsv", "libx265"]}


def hw_kind(name):
    return next((k for k in HW_KINDS if name.endswith("_" + k)), None)


def _pix(name, ten_bit):
    kind = hw_kind(name)
    if kind in ("qsv", "amf"):
        return "p010le" if ten_bit else "nv12"
    if kind == "nvenc":
        return "p010le" if ten_bit else "yuv420p"
    return "yuv420p10le" if ten_bit else "yuv420p"


def hw_encoder():
    """The graphics-card H.264 encoder this computer can use, or None."""
    for name in ENCODERS["h264"]:
        if hw_kind(name) and encoder_works(name):
            return name
    return None


def encoder_works(name, ten_bit=False):
    key = (name, ten_bit)
    with _enc_lock:
        if key not in _enc_ok:
            pix = _pix(name, ten_bit)
            try:
                r = subprocess.run([FFMPEG, "-hide_banner", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=0.3",
                                    "-pix_fmt", pix, "-c:v", name, "-f", "null", "-"],
                                   capture_output=True, text=True, creationflags=NOWIN, timeout=30)
                _enc_ok[key] = r.returncode == 0
            except (OSError, subprocess.TimeoutExpired):
                _enc_ok[key] = False
        return _enc_ok[key]


def pick_encoder(codec, ten_bit=False, prefer_hw=True):
    options = ENCODERS.get(codec, ["libx264"])
    if not prefer_hw:
        options = [o for o in options if not hw_kind(o)]
    for name in options:
        if encoder_works(name, ten_bit):
            return name
    raise FFError(f"No working encoder for {codec}")


def encoder_args(name, *, bitrate_mbps=None, quality=None, profile=None, level=None, ten_bit=False, gop=None):
    """Arguments for one of our supported encoders. B-frames are always off so pieces join cleanly."""
    kind = hw_kind(name)
    qsv = kind == "qsv"
    a = ["-c:v", name]
    if qsv:
        a += ["-preset", "medium", "-bf", "0"]
        a += ["-pix_fmt", "p010le" if ten_bit else "nv12"]
    elif kind == "nvenc":
        a += ["-preset", "p5", "-tune", "hq", "-bf", "0", "-pix_fmt", _pix(name, ten_bit)]
    elif kind == "amf":
        a += ["-quality", "balanced", "-bf", "0", "-pix_fmt", _pix(name, ten_bit)]
    elif name == "libx264":
        a += ["-preset", "fast", "-bf", "0", "-pix_fmt", "yuv420p10le" if ten_bit else "yuv420p"]
    elif name == "libx265":
        a += ["-preset", "fast", "-x265-params", "bframes=0:log-level=error", "-pix_fmt", "yuv420p10le" if ten_bit else "yuv420p"]
    if bitrate_mbps:
        if kind == "nvenc":
            a += ["-rc", "vbr"]
        elif kind == "amf":
            a += ["-rc", "vbr_peak"]
        a += ["-b:v", f"{bitrate_mbps}M", "-maxrate", f"{int(bitrate_mbps * 1.4)}M", "-bufsize", f"{int(bitrate_mbps * 2)}M"]
    else:
        q = quality or 18
        if qsv:
            a += ["-global_quality", str(q)]
        elif kind == "nvenc":
            a += ["-rc", "vbr", "-cq", str(q), "-b:v", "0"]
        elif kind == "amf":
            a += ["-rc", "cqp", "-qp_i", str(q), "-qp_p", str(q)]
        else:
            a += ["-crf", str(q)]
    if gop:
        a += ["-g", str(gop)]
    if profile:
        a += ["-profile:v", profile]
    if level and name.startswith("h264") or level and name == "libx264":
        a += ["-level", str(level) if qsv else f"{level / 10:.1f}"]
    return a
