"""On-request analysis: finding quiet parts, and lining up another file by its sound."""
import re

from .ff import ffmpeg, ffmpeg_pipe


def find_quiet(project, media, db, min_dur, job):
    clips = [c for c in project["clips"] if c["media"] in media and media[c["media"]].info
             and media[c["media"]].info.get("has_audio")]
    found = []
    for n, clip in enumerate(clips):
        m = media[clip["media"]]
        job.message = f"Listening to clip {n + 1} of {len(clips)}"
        base = n / max(1, len(clips))
        err = ffmpeg(["-i", m.path, "-map", "0:a:0", "-vn", "-af", f"silencedetect=noise={db}dB:d={min_dur}", "-f", "null", "-"],
                     job=job, duration=m.duration, loglevel="info",
                     on_progress=lambda f: setattr(job, "pct", base + f / max(1, len(clips))))
        shift = m.info["fmt_start"] - m.zero  # decoded time -> local time
        start = None
        for line in err.splitlines():
            ms = re.search(r"silence_start: (-?[\d.]+)", line)
            me = re.search(r"silence_end: (-?[\d.]+)", line)
            if ms:
                start = float(ms.group(1)) + shift
            elif me and start is not None:
                found.append((clip["id"], max(0.0, start), float(me.group(1)) + shift))
                start = None
        if start is not None:
            found.append((clip["id"], max(0.0, start), m.duration))
    out = []
    for cid, s, e in found:
        cut = sum(max(0.0, min(e, c["e"]) - max(s, c["s"])) for c in project["cuts"] if c["clip"] == cid)
        if e - s > 0 and cut / (e - s) < 0.8:  # skip parts that are already cut
            out.append({"clip": cid, "s": round(s, 3), "e": round(e, 3), "db": db})
    return out


def _envelope(path, ss=None, t=None, rate=8000, hop=40):
    """Mono loudness envelope at rate/hop values per second (200/s by default)."""
    import numpy as np
    args = []
    if ss is not None:
        args += ["-ss", f"{max(0.0, ss):.6f}"]
    args += ["-i", path]
    if t is not None:
        args += ["-t", f"{t:.6f}"]
    args += ["-map", "0:a:0", "-vn", "-ac", "1", "-ar", str(rate), "-f", "f32le", "-"]
    p = ffmpeg_pipe(args)
    raw = p.stdout.read()
    p.wait()
    x = np.frombuffer(raw, dtype="<f4")
    n = len(x) // hop
    if n < 10:
        return np.zeros(0), x
    e = np.sqrt((x[: n * hop].reshape(n, hop) ** 2).mean(axis=1) + 1e-10)
    return np.log(e), x


def _onsets(env):
    import numpy as np
    d = np.diff(env, prepend=env[:1])
    d = np.maximum(d, 0)
    return (d - d.mean()) / (d.std() + 1e-9)


def _xcorr(a, b):
    """Correlation of short b against long a for every lag where b fits inside a."""
    import numpy as np
    n = 1
    while n < len(a) + len(b):
        n *= 2
    fa = np.fft.rfft(a, n)
    fb = np.fft.rfft(b[::-1], n)
    c = np.fft.irfft(fa * fb, n)
    return c[len(b) - 1: len(a)]


def match(clip_media, s, e, other):
    """Find where in `other` the sound of clip_media[s:e] happens. Returns local time in `other` and a 0..1 score."""
    import numpy as np
    length = max(5.0, min(45.0, e - s))
    hop_rate = 200
    ref_env, _ = _envelope(clip_media.path, ss=clip_media.pos(s), t=length)
    cand_env, _ = _envelope(other.path)
    if len(ref_env) < 100 or len(cand_env) < len(ref_env):
        raise ValueError("Not enough sound to compare (is one of the files silent or too short?)")
    ra, ca = _onsets(ref_env), _onsets(cand_env)
    c = _xcorr(ca, ra)
    best = int(np.argmax(c))
    # score: normalized correlation of the envelopes at the best lag
    seg = cand_env[best: best + len(ref_env)]
    score = float(np.corrcoef(seg, ref_env)[0, 1]) if len(seg) == len(ref_env) else 0.0
    coarse = best / hop_rate  # seconds from decoded start of `other`
    # refine on the raw sound, +-50 ms
    _, ref_raw = _envelope(clip_media.path, ss=clip_media.pos(s), t=min(length, 10.0))
    _, cand_raw = _envelope(other.path, ss=coarse - 0.05, t=min(length, 10.0) + 0.1)
    fine = 0.0
    if len(cand_raw) > len(ref_raw) > 1000:
        cr = _xcorr(cand_raw - cand_raw.mean(), ref_raw - ref_raw.mean())
        fine = int(np.argmax(cr)) / 8000.0 - min(0.05, coarse)
    t_decoded = coarse + fine
    local = t_decoded + other.info["fmt_start"] - other.zero
    return {"at": round(local, 4), "score": round(max(0.0, score), 3)}


def find_scenes(project, media, job, threshold=0.45):
    """Find sudden jumps in the picture (a recording paused and restarted, a camera switched off and on).

    Reads the small preview copy when it's ready (fast); the original file otherwise, shrunk first.
    Returns suggestions {clip, s, e, score}; the first frame of each clip is not reported.
    """
    clips = [c for c in project["clips"] if c["media"] in media and media[c["media"]].info
             and media[c["media"]].kind == "video" and not media[c["media"]].error]
    out = []
    for n, clip in enumerate(clips):
        m = media[clip["media"]]
        job.message = f"Looking at clip {n + 1} of {len(clips)}"
        base = n / max(1, len(clips))
        src = m.proxy_path if m.proxy.get("state") == "ready" else m.path
        # Frame 0 is selected too, as the time reference: local time = pts - first pts.
        vf = f"scale=256:-2,select='eq(n,0)+gt(scene,{threshold})',showinfo"
        err = ffmpeg(["-i", src, "-map", "0:v:0", "-an", "-vf", vf, "-f", "null", "-"],
                     job=job, duration=m.duration, loglevel="info",
                     on_progress=lambda f: setattr(job, "pct", base + f / max(1, len(clips))))
        times = [float(x) for x in re.findall(r"Parsed_showinfo.*?pts_time:\s*(-?[\d.]+)", err)]
        if not times:
            continue
        t0, last = times[0], -10.0
        cuts = [c for c in project["cuts"] if c["clip"] == clip["id"]]
        for t in times[1:]:
            local = t - t0
            if local < 1.0 or local - last < 2.0 or local > m.duration - 0.5:
                continue
            last = local
            if any(c["s"] - 0.5 <= local <= c["e"] + 0.5 for c in cuts):
                continue  # already inside (or at the edge of) a cut
            out.append({"clip": clip["id"], "s": round(local, 3), "e": round(min(m.duration, local + 0.5), 3)})
    return out
