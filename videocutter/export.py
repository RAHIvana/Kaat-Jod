"""Export: Smart (re-encode only up to the next key frame), Full re-encode, or Fast (copy only).

Video is built as a list of pieces (encoded or stream-copied), joined with the concat demuxer.
Sound is rebuilt separately as exact-length PCM pieces, joined, optionally loudness-normalised, then AAC.
"""
import bisect
import json
import os
import re
import shutil
import wave

from . import plan
from .ff import FFError, ffmpeg, pick_encoder, encoder_args, probe_text

SR = 48000
FADE = 0.012
PRESETS = {
    "yt4k_h264": {"codec": "h264", "w": 3840, "h": 2160, "mbps": 45},
    "yt4k_hevc": {"codec": "hevc", "w": 3840, "h": 2160, "mbps": 25},
    "yt1080_h264": {"codec": "h264", "w": 1920, "h": 1080, "mbps": 12},
    "same": None,
}


def fmt_yt(t):
    t = int(t)
    h, m, s = t // 3600, t % 3600 // 60, t % 60
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def count_frames(path):
    return len(probe_text(path, "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0").split())


class Exporter:
    def __init__(self, project, media, settings, job):
        self.project, self.media, self.s, self.job = project, media, settings, job
        self.mode = settings.get("mode", "smart")
        self.out = settings["out_path"]
        self.work = self.out + ".parts"
        self.stats = {"frames_encoded": 0, "frames_copied": 0, "pieces": 0, "fallbacks": []}

    # ---------- progress ----------
    def _set(self, stage_from, stage_to, frac, msg=None):
        self.job.pct = stage_from + (stage_to - stage_from) * max(0.0, min(1.0, frac))
        if msg:
            self.job.message = msg

    # ---------- main ----------
    def run(self):
        if not self.out:
            raise ValueError("Choose where to save the video first")
        os.makedirs(self.work, exist_ok=True)
        try:
            self._prepare()
            self._video()
            self._audio()
            self._finish()
        finally:
            shutil.rmtree(self.work, ignore_errors=True)
        return {"path": self.out, "duration": self.total, **self.stats, "chapters_txt": getattr(self, "chapters_txt", None)}

    def _prepare(self):
        self.job.message = "Checking your files"
        used = {c["media"] for c in self.project["clips"]} | {r["media"] for r in self.project["replacements"]}
        for mid in used:
            m = self.media.get(mid)
            if m and not m.error and m.kind == "video":
                m.load_frames()
        ps = plan.pieces(self.project, self.media)
        if not ps:
            raise ValueError("Nothing to export: the timeline is empty or everything is cut")
        # Output format = the picture format that fills most of the final video (so a short
        # 720p slow-motion clip at the start doesn't turn a 4K event into 720p).
        share = {}
        for p in ps:
            pm = self.media[p["pic_media"]]
            key = (pm.v["codec"], pm.v["width"], pm.v["height"], pm.v["pix_fmt"])
            share.setdefault(key, [0.0, pm])[0] += p["b"] - p["a"]
        ref = max(share.values(), key=lambda x: x[0])[1].v
        preset = PRESETS.get(self.s.get("preset")) if self.mode == "full" else None
        self.target = {
            "codec": preset["codec"] if preset else ref["codec"],
            "w": preset["w"] if preset else ref["width"], "h": preset["h"] if preset else ref["height"],
            "pix_fmt": ref["pix_fmt"], "ten_bit": ref["ten_bit"] if not preset else False,
            "level": ref.get("level") if not preset else None, "mbps": preset["mbps"] if preset else None,
            "fps": ref["fps"],
            "color": [x for k, v in (("-color_primaries", ref.get("primaries")), ("-color_trc", ref.get("transfer")),
                                     ("-colorspace", ref.get("space"))) if v and v != "unknown" for x in (k, v)],
        }
        if self.target["codec"] not in ("h264", "hevc"):
            if self.mode != "full":
                raise ValueError(f"Smart and Fast export need H.264 or HEVC video (yours is {self.target['codec']}). "
                                 "Choose Re-encode everything.")
        self.runs = []
        for run in plan.picture_runs(ps):
            r = self._plan_run(run)
            if r:
                self.runs.append(r)
        # output timeline
        t = 0.0
        self.pieces = []
        for r in self.runs:
            for p in r["pieces"]:
                p["out0"], p["out1"] = t, t + p["dur"]
                t += p["dur"]
                self.pieces.append(p)
        self.total = t

    def _compatible(self, m):
        v = m.v
        return (v["codec"] == self.target["codec"] and v["width"] == self.target["w"]
                and v["height"] == self.target["h"] and v["pix_fmt"] == self.target["pix_fmt"])

    def _plan_run(self, run):
        m = self.media[run["media"]]
        lt = m.local_times_cache
        n = len(lt)
        i0 = bisect.bisect_left(lt, run["start"] - 1e-4)
        i1 = min(n - 1, bisect.bisect_left(lt, run["end"] - 1e-4) - 1)
        if i1 < i0:
            return None
        ops = []
        keys = m.keys
        if self.mode == "full" or not self._compatible(m):
            if self.mode != "full":
                self.stats["fallbacks"].append(m.info["name"])
            ops = [("enc", i0, i1)]
        elif self.mode == "smart":
            ka, kb = bisect.bisect_left(keys, i0), bisect.bisect_right(keys, i1)
            kk = keys[ka:kb]
            if not kk:
                ops = [("enc", i0, i1)]
            else:
                k1 = kk[0]
                if k1 > i0:
                    ops.append(("enc", i0, k1 - 1))
                if m.v["bframes"]:
                    k2 = kk[-1]
                    if k2 > k1:
                        ops.append(("copy", k1, k2 - 1))
                    ops.append(("enc", k2, i1))
                else:
                    ops.append(("copy", k1, i1))
        else:  # fast: move the start to the nearest key frame, copy everything
            j = bisect.bisect_right(keys, i0)
            kp = keys[j - 1] if j > 0 else None
            kn = keys[j] if j < len(keys) and keys[j] <= i1 else None
            if kp is None and kn is None:
                ops = [("enc", i0, i1)]
            else:
                start = kp if kn is None or (kp is not None and i0 - kp <= kn - i0) else kn
                i0 = start
                ops = [("copy", i0, i1)]
        # snap piece edges to frames of this picture source; sound moves by the same amount to stay in sync
        T = m.frame_time
        ps = run["pieces"]
        edges = [T(i0)]
        for p in ps[1:]:
            j = min(max(bisect.bisect_left(lt, p["pic_at"] - 1e-4), i0), i1 + 1)
            edges.append(T(j))
        edges.append(T(i1 + 1))
        keep = []
        for p, t0, t1 in zip(ps, edges, edges[1:]):
            if t1 - t0 <= 1e-6:
                continue
            p["dur"] = t1 - t0
            p["snd_start"] = p["snd_at"] + (t0 - p["pic_at"])
            keep.append(p)
        return {"media": run["media"], "i0": i0, "i1": i1, "ops": ops, "pieces": keep}

    # ---------- video ----------
    def _encoder(self, prefer_hw=True):
        return pick_encoder(self.target["codec"], self.target["ten_bit"], prefer_hw)

    def _enc_args(self, name):
        t = self.target
        if t["codec"] == "h264":
            prof = "high10" if t["ten_bit"] else "high"
        else:
            prof = "main10" if t["ten_bit"] else "main"
        return encoder_args(name, bitrate_mbps=t["mbps"], quality=18 if not t["mbps"] else None,
                            profile=prof, level=t["level"], ten_bit=t["ten_bit"])

    def _encode(self, m, a, b, out):
        t = self.target
        lt = m.local_times_cache
        pos = max(0.0, m.pos(lt[a]) - 0.001)
        vf = []
        if (m.v["width"], m.v["height"]) != (t["w"], t["h"]):
            vf.append(f"scale={t['w']}:{t['h']}:force_original_aspect_ratio=decrease,"
                      f"pad={t['w']}:{t['h']}:(ow-iw)/2:(oh-ih)/2,setsar=1")
        count = ["-frames:v", str(b - a + 1)]
        if self.mode == "full" and self.s.get("cfr"):
            vf.append(f"fps={round(t['fps'] * 1000) / 1000}")
            count = ["-t", f"{m.frame_time(b + 1) - lt[a]:.6f}"]
        base = ["-ss", f"{pos:.6f}", "-i", m.path, "-map", "0:v:0", *count, "-an"]
        if vf:
            base += ["-vf", ",".join(vf)]
        dur = m.frame_time(b + 1) - lt[a]
        last = None
        for hw in (True, False):
            try:
                name = self._encoder(hw)
                ffmpeg([*base, *self._enc_args(name), *t["color"], "-video_track_timescale", "90000", out],
                       job=self.job, duration=dur, on_progress=self._op_progress)
                return
            except FFError as e:
                last = e
        raise last

    def _copy(self, m, a, b, out):
        lt = m.local_times_cache
        pos = m.pos(lt[a]) + 0.001
        ffmpeg(["-ss", f"{pos:.6f}", "-i", m.path, "-map", "0:v:0", "-frames:v", str(b - a + 1), "-c:v", "copy", "-an",
                "-avoid_negative_ts", "make_zero", "-video_track_timescale", "90000", out], job=self.job)
        return count_frames(out) == b - a + 1

    def _op_progress(self, frac):
        self._set(0.0, 0.75, (self._done_w + frac * self._cur_w) / self._total_w)

    def _video(self):
        ops = [(r, op) for r in self.runs for op in r["ops"]]
        weight = lambda op: (op[2] - op[1] + 1) * (1.0 if op[0] == "enc" else 0.04)
        self._total_w = sum(weight(o) for _, o in ops) or 1.0
        self._done_w = 0.0
        files = []
        for n, (r, op) in enumerate(ops):
            m = self.media[r["media"]]
            kind, a, b = op
            out = os.path.join(self.work, f"v{n:05d}.mp4")
            self._cur_w = weight(op)
            what = "Re-encoding" if kind == "enc" else "Copying"
            self._set(0.0, 0.75, self._done_w / self._total_w, f"{what} part {n + 1} of {len(ops)}")
            if kind == "copy" and not self._copy(m, a, b, out):
                kind = "enc"  # couldn't copy exactly: fall back to encoding this piece
                self.stats["fallbacks"].append(f"{m.info['name']} part {n + 1}")
            if kind == "enc":
                self._encode(m, a, b, out)
                self.stats["frames_encoded"] += b - a + 1
            else:
                self.stats["frames_copied"] += b - a + 1
            # exact length of this piece, so the join never drifts from the sound
            files.append((out, m.frame_time(b + 1) - m.frame_time(a)))
            self._done_w += self._cur_w
        self.stats["pieces"] = len(files)
        lst = os.path.join(self.work, "video.txt")
        with open(lst, "w", encoding="utf-8") as f:
            for x, d in files:
                f.write("file '" + x.replace("\\", "/").replace("'", "'\\''") + f"'\nduration {d:.6f}\n")
        self.video = os.path.join(self.work, "video.mp4")
        self._set(0.0, 0.75, 1.0, "Joining the video parts")
        ffmpeg(["-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", self.video], job=self.job)

    # ---------- audio ----------
    def _audio(self):
        fades = self.s.get("fades", True)
        wavs = []
        prev = None
        for n, p in enumerate(self.pieces):
            self._set(0.75, 0.88, n / len(self.pieces), f"Building sound part {n + 1} of {len(self.pieces)}")
            N = round(p["out1"] * SR) - round(p["out0"] * SR)
            if N <= 0:
                continue
            sm = self.media[p["snd_media"]]
            cont_prev = (prev is not None and prev["snd_media"] == p["snd_media"]
                         and abs(prev["snd_start"] + prev["dur"] - p["snd_start"]) < 0.002)
            nxt = self.pieces[n + 1] if n + 1 < len(self.pieces) else None
            cont_next = (nxt is not None and nxt["snd_media"] == p["snd_media"]
                         and abs(p["snd_start"] + p["dur"] - nxt["snd_start"]) < 0.002)
            af = ["aresample=48000", "aformat=sample_fmts=s16:channel_layouts=stereo"]
            out = os.path.join(self.work, f"a{n:05d}.wav")
            if sm.info.get("has_audio") and not sm.error:
                pos = sm.pos(p["snd_start"])
                lead = 0.0
                if pos < 0:
                    lead, pos = -pos, 0.0
                if lead:
                    af.append(f"adelay={int(lead * 1000)}:all=1")
                af += ["apad", f"atrim=end_sample={N}"]
                if fades and not cont_prev:
                    af.append(f"afade=t=in:d={FADE}")
                if fades and not cont_next:
                    af.append(f"afade=t=out:st={max(0.0, N / SR - FADE):.6f}:d={FADE}")
                src = ["-ss", f"{pos:.6f}", "-i", sm.path, "-map", "0:a:0", "-vn"]
            else:
                af = [f"atrim=end_sample={N}"]
                src = ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
            ffmpeg([*src, "-af", ",".join(af), "-c:a", "pcm_s16le", "-f", "wav", out], job=self.job)
            wavs.append((out, N))
            prev = p
        joined = os.path.join(self.work, "sound.wav")
        with wave.open(joined, "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(SR)
            for path, N in wavs:
                with wave.open(path, "rb") as r:
                    data = r.readframes(N)
                missing = N * 4 - len(data)
                if missing > 0:
                    data += b"\x00" * missing
                w.writeframes(data[:N * 4])
        self.audio = os.path.join(self.work, "sound.m4a")
        aac = ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"]
        if self.s.get("loudnorm", True):
            self._set(0.88, 0.96, 0.0, "Evening out loudness (measuring)")
            err = ffmpeg(["-i", joined, "-af", "loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"],
                         job=self.job, duration=self.total, on_progress=lambda f: self._set(0.88, 0.92, f), loglevel="info")
            mjson = re.findall(r"\{[^{}]*\"input_i\"[^{}]*\}", err)
            if mjson:
                mm = json.loads(mjson[-1])
                ln = (f"loudnorm=I=-14:TP=-1.5:LRA=11:measured_I={mm['input_i']}:measured_TP={mm['input_tp']}:"
                      f"measured_LRA={mm['input_lra']}:measured_thresh={mm['input_thresh']}:offset={mm['target_offset']}:linear=true")
            else:
                ln = "loudnorm=I=-14:TP=-1.5:LRA=11"
            self.job.message = "Evening out loudness"
            ffmpeg(["-i", joined, "-af", ln + ",aresample=48000", *aac, self.audio],
                   job=self.job, duration=self.total, on_progress=lambda f: self._set(0.92, 0.97, f))
        else:
            self.job.message = "Encoding sound"
            ffmpeg(["-i", joined, *aac, self.audio], job=self.job, duration=self.total,
                   on_progress=lambda f: self._set(0.88, 0.97, f))

    # ---------- chapters + final file ----------
    def chapter_times(self):
        out = []
        for ch in self.project.get("chapters", []):
            t = None
            for p in self.pieces:
                if p["clip"] == ch["clip"] and p["a"] - 1e-6 <= ch["t"] < p["b"]:
                    t = p["out0"] + (ch["t"] - p["a"])
                    break
            if t is None:  # inside a cut: chapter starts where that clip resumes
                nxt = next((p for p in self.pieces if p["clip"] == ch["clip"] and p["a"] >= ch["t"]), None)
                t = nxt["out0"] if nxt else None
            if t is not None:
                out.append((max(0.0, t), ch.get("title") or "Chapter"))
        return sorted(out)

    def _finish(self):
        self._set(0.97, 1.0, 0.0, "Writing the final video")
        chs = self.chapter_times()
        meta = os.path.join(self.work, "meta.txt")
        with open(meta, "w", encoding="utf-8") as f:
            f.write(";FFMETADATA1\n")
            f.write(f"title={self.project.get('name', '')}\n")
            for i, (t, title) in enumerate(chs):
                end = chs[i + 1][0] if i + 1 < len(chs) else self.total
                safe = re.sub(r"([=;#\\\n])", r"\\\1", title)
                f.write(f"[CHAPTER]\nTIMEBASE=1/1000\nSTART={int(t * 1000)}\nEND={int(end * 1000)}\ntitle={safe}\n")
        tmp = self.out + ".tmp.mp4"
        ffmpeg(["-i", self.video, "-i", self.audio, "-f", "ffmetadata", "-i", meta, "-map", "0:v", "-map", "1:a",
                "-map_metadata", "2", "-map_chapters", "2", "-c", "copy", "-movflags", "+faststart", tmp],
               job=self.job)
        os.replace(tmp, self.out)
        if self.s.get("chapters_txt", True) and chs:
            self.chapters_txt = os.path.splitext(self.out)[0] + " - chapters.txt"
            with open(self.chapters_txt, "w", encoding="utf-8") as f:
                f.write("\n".join(f"{fmt_yt(t)} {title}" for t, title in chs) + "\n")
