"""Media files: probing, frame index, preview copies (proxies) and waveforms. All cached per file."""
import bisect
import hashlib
import json
import os
import shutil
import threading
import time

from . import DATA_DIR
from .ff import Cancelled, FFError, ffmpeg, ffmpeg_pipe, pick_encoder, probe_json, probe_text, encoder_args

VIDEO_EXT = {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".mts", ".m2ts", ".3gp", ".webm"}
AUDIO_EXT = {".m4a", ".mp3", ".wav", ".aac", ".flac", ".ogg", ".opus", ".wma"}
CACHE_ROOT = os.path.join(DATA_DIR, "cache")
WAVE_RATE = 50  # waveform values per second


def _cache_key(path, st):
    return hashlib.sha1(f"{path.lower()}|{st.st_size}|{st.st_mtime_ns}".encode()).hexdigest()[:20]


def clean_cache(keep=(), max_age_days=45):
    """Delete cached preview copies that are no longer useful: the original file was deleted, moved or changed,
    or no project has used it for max_age_days. Returns bytes freed."""
    freed, now = 0, time.time()
    try:
        names = os.listdir(CACHE_ROOT)
    except OSError:
        return 0
    for name in names:
        d = os.path.join(CACHE_ROOT, name)
        if name in keep or not os.path.isdir(d):
            continue
        stale = False
        try:
            with open(os.path.join(d, "info.json"), encoding="utf-8") as f:
                src = json.load(f).get("path")
            stale = not src or not os.path.exists(src) or _cache_key(os.path.abspath(src), os.stat(src)) != name
        except (OSError, ValueError):
            stale = True  # no readable info: left over from an interrupted first look at a file
        used = os.path.join(d, ".used")
        last = os.path.getmtime(used) if os.path.exists(used) else os.path.getmtime(d)
        if stale or now - last > max_age_days * 86400:
            for root, _, files in os.walk(d):
                for f in files:
                    try:
                        freed += os.path.getsize(os.path.join(root, f))
                    except OSError:
                        pass
            shutil.rmtree(d, ignore_errors=True)
    return freed


def is_media(path):
    return os.path.splitext(path)[1].lower() in VIDEO_EXT | AUDIO_EXT


def _f(x, default=None):
    try:
        return float(x)
    except (TypeError, ValueError):
        return default


def _rate(s):
    try:
        n, d = s.split("/")
        return float(n) / float(d) if float(d) else None
    except Exception:
        return None


def probe(path):
    j = probe_json(path, "-show_entries",
                   "format=duration,start_time,bit_rate:format_tags=creation_time:"
                   "stream=index,codec_type,codec_name,profile,level,width,height,pix_fmt,avg_frame_rate,r_frame_rate,"
                   "color_primaries,color_transfer,color_space,has_b_frames,start_time,duration,sample_rate,channels:"
                   "stream_disposition=attached_pic")
    streams = j.get("streams", [])
    vs = next((s for s in streams if s.get("codec_type") == "video"
               and not (s.get("disposition") or {}).get("attached_pic")), None)
    au = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not vs and not au:
        raise FFError("No video or audio found in this file")
    fmt = j.get("format", {})
    info = {
        "name": os.path.basename(path), "path": path, "kind": "video" if vs else "audio",
        "size": os.path.getsize(path), "fmt_start": _f(fmt.get("start_time"), 0.0) or 0.0,
        "duration": _f(fmt.get("duration"), 0.0), "created": (fmt.get("tags") or {}).get("creation_time"),
        "has_audio": au is not None, "audio": None, "video": None,
    }
    if au:
        info["audio"] = {"codec": au.get("codec_name"), "rate": int(au.get("sample_rate") or 0),
                         "channels": au.get("channels"), "start": _f(au.get("start_time"), 0.0) or 0.0}
    if vs:
        pix = vs.get("pix_fmt") or ""
        info["video"] = {
            "codec": vs.get("codec_name"), "profile": vs.get("profile"), "level": vs.get("level"),
            "width": vs.get("width"), "height": vs.get("height"), "pix_fmt": pix,
            "fps": _rate(vs.get("avg_frame_rate")) or _rate(vs.get("r_frame_rate")) or 30.0,
            "bframes": int(vs.get("has_b_frames") or 0), "ten_bit": "10" in pix,
            "primaries": vs.get("color_primaries"), "transfer": vs.get("color_transfer"), "space": vs.get("color_space"),
            "hdr": vs.get("color_transfer") in ("smpte2084", "arib-std-b67"),
            "start": _f(vs.get("start_time"), 0.0) or 0.0,
        }
    return info


class Media:
    """One source file. Times called 'local' are seconds from the first video frame (or first audio sample)."""

    def __init__(self, mid, path):
        self.id, self.path = mid, os.path.abspath(path)
        self.info = None
        self.pts = None      # sorted absolute frame times (video only)
        self.keys = None     # sorted indices of key frames
        self.error = None
        self.proxy = {"state": "queued", "pct": 0.0}
        self.wave = {"state": "queued", "pct": 0.0}
        self._lock = threading.Lock()
        if not os.path.exists(self.path):
            self.error = "File not found"
            self.proxy = {"state": "missing", "pct": 0}
            self.wave = {"state": "missing", "pct": 0}
            return
        st = os.stat(self.path)
        self.cache = os.path.join(CACHE_ROOT, _cache_key(self.path, st))
        os.makedirs(self.cache, exist_ok=True)
        try:  # last time a project used this file; old, unused preview copies are cleaned up after a while
            with open(os.path.join(self.cache, ".used"), "w") as f:
                f.write(str(time.time()))
        except OSError:
            pass
        ip = os.path.join(self.cache, "info.json")
        if os.path.exists(ip):
            with open(ip, encoding="utf-8") as f:
                self.info = json.load(f)
            self.info["path"] = self.path
        else:
            self.info = probe(self.path)
            with open(ip, "w", encoding="utf-8") as f:
                json.dump(self.info, f)
        if os.path.exists(self.proxy_path):
            self.proxy = {"state": "ready", "pct": 1.0}
        if not self.info["has_audio"]:
            self.wave = {"state": "none", "pct": 1.0}
        elif os.path.exists(self.wave_path):
            self.wave = {"state": "ready", "pct": 1.0}

    # ----- paths -----
    @property
    def proxy_path(self):
        return os.path.join(self.cache, "proxy.mp4" if self.kind == "video" else "proxy.m4a")

    @property
    def wave_path(self):
        return os.path.join(self.cache, "wave.bin")

    @property
    def kind(self):
        return self.info["kind"] if self.info else "missing"

    @property
    def v(self):
        return self.info.get("video") if self.info else None

    # ----- time base -----
    @property
    def zero(self):
        """Absolute timestamp of local time 0."""
        if self.kind == "video":
            if self.pts:
                return self.pts[0]
            return self.v["start"]
        return (self.info.get("audio") or {}).get("start", 0.0)

    def pos(self, local):
        """ffmpeg -ss position for a local time (ffmpeg seeks relative to the file's start_time)."""
        return local + self.zero - self.info["fmt_start"]

    @property
    def frame_dur(self):
        return 1.0 / (self.v["fps"] or 30.0) if self.v else 0.0

    @property
    def duration(self):
        if self.kind == "video" and self.pts:
            return self.pts[-1] - self.pts[0] + self.frame_dur
        return self.info["duration"] if self.info else 0.0

    # ----- frame index -----
    def load_frames(self):
        with self._lock:
            if self.pts is not None or self.kind != "video":
                return
            fp = os.path.join(self.cache, "frames.json")
            if os.path.exists(fp):
                with open(fp, encoding="utf-8") as f:
                    d = json.load(f)
            else:
                out = probe_text(self.path, "-select_streams", "v:0", "-show_entries", "packet=pts_time,flags",
                                 "-of", "csv=p=0")
                rows = []
                for line in out.split():
                    parts = line.split(",")
                    t = _f(parts[0])
                    if t is not None:
                        rows.append((t, len(parts) > 1 and "K" in parts[1]))
                rows.sort()
                d = {"pts": [r[0] for r in rows], "keys": [i for i, r in enumerate(rows) if r[1]]}
                with open(fp, "w", encoding="utf-8") as f:
                    json.dump(d, f)
            self.pts, self.keys = d["pts"], d["keys"]

    def local_times(self):
        z = self.pts[0]
        return [p - z for p in self.pts]

    def frame_index(self, local):
        """Index of the first frame at or after a local time."""
        return bisect.bisect_left(self.local_times_cache, local - 1e-4)

    @property
    def local_times_cache(self):
        if getattr(self, "_lt", None) is None or len(self._lt) != len(self.pts):
            self._lt = self.local_times()
        return self._lt

    def frame_time(self, i):
        lt = self.local_times_cache
        return lt[i] if i < len(lt) else lt[-1] + self.frame_dur

    # ----- background work -----
    @property
    def playable(self):
        """Can the editor window play the original file directly (no preview copy needed)?"""
        if self.error or not self.info:
            return False
        if self.kind != "video":
            return True
        v = self.v
        return v["codec"] == "h264" and not v.get("ten_bit")

    def build_proxy(self, job=None):
        if self.proxy["state"] == "ready" or self.error:
            return
        if job is not None and job.cancelled:  # preview copies were turned off before this one started
            self.proxy = {"state": "off", "pct": 0.0}
            return
        self.proxy = {"state": "running", "pct": 0.0}
        tmp = self.proxy_path + ".tmp" + os.path.splitext(self.proxy_path)[1]
        prog = lambda p: self.proxy.update(pct=p)
        try:
            if self.kind == "video":
                self.load_frames()
                audio = ["-map", "0:a:0", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2"] if self.info["has_audio"] else []
                last = None
                for enc in (pick_encoder("h264"), "libx264"):
                    try:
                        ea = encoder_args(enc, quality=27, gop=15, profile="high")
                        if enc == "libx264":
                            ea = [x if x != "fast" else "ultrafast" for x in ea]
                        ffmpeg(["-i", self.path, "-map", "0:v:0", *audio, "-vf", "scale=-2:540", *ea,
                                "-movflags", "+faststart", tmp], job=job, duration=self.duration, on_progress=prog)
                        last = None
                        break
                    except FFError as e:
                        if job is not None and job.cancelled:
                            raise Cancelled() from e
                        last = e
                if last:
                    raise last
            else:
                ffmpeg(["-i", self.path, "-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
                        "-movflags", "+faststart", tmp], job=job, duration=self.duration, on_progress=prog)
            os.replace(tmp, self.proxy_path)
            self.proxy = {"state": "ready", "pct": 1.0}
        except Exception as e:
            stopped = isinstance(e, Cancelled) or (job is not None and job.cancelled)
            self.proxy = {"state": "off", "pct": 0.0} if stopped else {"state": "error", "pct": 0.0, "error": str(e)[-300:]}
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except OSError:
                    pass
            raise

    def build_wave(self, job=None):
        if self.wave["state"] in ("ready", "none") or self.error:
            return
        import numpy as np
        self.wave = {"state": "running", "pct": 0.0}
        rate = 4000
        per = rate // WAVE_RATE
        p = ffmpeg_pipe(["-i", self.path, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", str(rate), "-f", "s16le", "-"])
        chunks, carry, done = [], b"", 0
        total = max(1.0, self.info["duration"] * rate * 2)
        try:
            while True:
                if job is not None and job.cancelled:
                    p.kill()
                    raise RuntimeError("cancelled")
                buf = p.stdout.read(rate * 2 * 10)
                if not buf:
                    break
                done += len(buf)
                buf = carry + buf
                n = (len(buf) // (per * 2)) * per * 2
                carry = buf[n:]
                a = np.abs(np.frombuffer(buf[:n], dtype="<i2").astype(np.int32))
                if a.size:
                    chunks.append(a.reshape(-1, per).max(axis=1))
                self.wave["pct"] = min(1.0, done / total)
            p.wait()
            peaks = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.int32)
            vals = np.sqrt(np.clip(peaks / 32768.0, 0, 1)) * 255  # sqrt so quiet parts stay visible
            with open(self.wave_path + ".tmp", "wb") as f:
                f.write(vals.astype(np.uint8).tobytes())
            os.replace(self.wave_path + ".tmp", self.wave_path)
            self.wave = {"state": "ready", "pct": 1.0}
        except Exception as e:
            self.wave = {"state": "error", "pct": 0.0, "error": str(e)[-300:]}
            raise

    def public(self):
        """What the UI needs to know."""
        d = {"id": self.id, "path": self.path, "name": os.path.basename(self.path), "kind": self.kind,
             "error": self.error, "proxy": self.proxy, "wave": self.wave}
        if self.info:
            d.update(duration=self.duration, size=self.info["size"], has_audio=self.info["has_audio"],
                     created=self.info.get("created"), video=self.v, audio=self.info.get("audio"))
        return d


def clear_cache():
    shutil.rmtree(CACHE_ROOT, ignore_errors=True)
