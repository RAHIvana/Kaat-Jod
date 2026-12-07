"""Turn a project into an ordered list of output pieces.

Each piece says: for this stretch of the final video, take the picture from (media, time) and the sound
from (media, time). Nothing is ever mixed: one picture source and one sound source per piece.
"""


def merge(intervals):
    out = []
    for a, b in sorted(intervals):
        if b <= a:
            continue
        if out and a <= out[-1][1] + 1e-6:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def subtract(a, b, holes):
    kept, cur = [], a
    for s, e in merge(holes):
        if e <= cur or s >= b:
            continue
        if s > cur:
            kept.append((cur, min(s, b)))
        cur = max(cur, e)
    if cur < b:
        kept.append((cur, b))
    return [(x, y) for x, y in kept if y - x > 1e-3]


def pieces(project, media):
    """media: id -> Media. Returns list of dicts with clip, a, b, pic_media, pic_at, snd_media, snd_at."""
    out = []
    for clip in project["clips"]:
        m = media.get(clip["media"])
        if not m or m.error or m.kind != "video":
            continue
        dur = m.duration
        cuts = [(max(0.0, c["s"]), min(dur, c["e"])) for c in project["cuts"] if c["clip"] == clip["id"]]
        reps = [r for r in project["replacements"] if r["clip"] == clip["id"] and r["media"] in media
                and not media[r["media"]].error]
        for a, b in subtract(0.0, dur, cuts):
            marks = sorted({a, b} | {x for r in reps for x in (r["s"], r["e"]) if a < x < b})
            for x, y in zip(marks, marks[1:]):
                if y - x < 1e-3:
                    continue
                mid = (x + y) / 2
                pic = next((r for r in reversed(reps) if r["kind"] in ("picture", "both") and r["s"] <= mid < r["e"]
                            and media[r["media"]].kind == "video"), None)
                snd = next((r for r in reversed(reps) if r["kind"] in ("sound", "both") and r["s"] <= mid < r["e"]), None)
                out.append({
                    "clip": clip["id"], "a": x, "b": y,
                    "pic_media": pic["media"] if pic else clip["media"],
                    "pic_at": pic["at"] + (x - pic["s"]) if pic else x,
                    "snd_media": snd["media"] if snd else clip["media"],
                    "snd_at": snd["at"] + (x - snd["s"]) if snd else x,
                })
    return out


def picture_runs(ps):
    """Group consecutive pieces that continue the same picture source without a jump."""
    runs = []
    for p in ps:
        if runs:
            r = runs[-1]
            last = r["pieces"][-1]
            if (last["pic_media"] == p["pic_media"]
                    and abs(last["pic_at"] + (last["b"] - last["a"]) - p["pic_at"]) < 1e-3):
                r["pieces"].append(p)
                r["end"] = p["pic_at"] + (p["b"] - p["a"])
                continue
        runs.append({"media": p["pic_media"], "start": p["pic_at"], "end": p["pic_at"] + (p["b"] - p["a"]), "pieces": [p]})
    return runs
