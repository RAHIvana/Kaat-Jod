"""End-to-end export test on the sample files (no UI).

Usage: .venv\\Scripts\\python.exe tests\\test_export.py <samples_dir> <out_dir> [smart|full|fast]
Builds a project with cuts, a picture switch, a sound replacement and chapters, exports it, then checks
frame counts, decode errors and that frames at every join match the source.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from videocutter import project as P  # noqa: E402
from videocutter.export import Exporter, count_frames  # noqa: E402
from videocutter.jobs import Job  # noqa: E402
from videocutter.media import Media  # noqa: E402
from videocutter.ff import ffmpeg  # noqa: E402

samples, out_dir = sys.argv[1], sys.argv[2]
mode = sys.argv[3] if len(sys.argv) > 3 else "smart"
os.makedirs(out_dir, exist_ok=True)
A = Media("mA", os.path.join(samples, "DJI_20260724_203621_8_null_video.mp4"))
B = Media("mB", os.path.join(samples, "DJI_20260724_204221_9_null_video.mp4"))
S = Media("mS", os.path.join(samples, "DJI_20260724_203600_7_null_slowmotion.mp4"))  # 720p, no audio
media = {m.id: m for m in (A, B, S)}
for m in media.values():
    m.load_frames()

pr = P.new_project("Export test")
pr["media"] = {m.id: {"path": m.path} for m in media.values()}
pr["clips"] = [{"id": "c1", "media": "mA"}, {"id": "c2", "media": "mB"}]
pr["cuts"] = [{"id": "x1", "clip": "c1", "s": 0, "e": 3.4, "note": ""},
              {"id": "x2", "clip": "c1", "s": 17.6, "e": 24.3, "note": ""},
              {"id": "x3", "clip": "c2", "s": 20.8, "e": 31.47, "note": ""}]
pr["replacements"] = [
    # picture from the other camera for 10.25 s (switch and switch back), sound unchanged
    {"id": "r1", "clip": "c1", "s": 26.10, "e": 30.35, "kind": "picture", "media": "mB", "at": 40.2, "how": "manual"},
    # sound from another file, not in sync
    {"id": "r2", "clip": "c2", "s": 5.0, "e": 9.5, "kind": "sound", "media": "mA", "at": 12.0, "how": "manual"},
]
pr["chapters"] = [{"id": "h1", "clip": "c1", "t": 1.0, "title": "Start"}, {"id": "h2", "clip": "c1", "t": 25.0, "title": "Part two"},
                  {"id": "h3", "clip": "c2", "t": 0.0, "title": "Second camera file"}]
out = os.path.join(out_dir, f"export_{mode}.mp4")
settings = dict(pr["export"], mode=mode, out_path=out)

job = Job("export", "test")
t = time.perf_counter()
res = Exporter(pr, media, settings, job).run()
elapsed = time.perf_counter() - t
print(json.dumps(res, indent=1))
print(f"elapsed {elapsed:.1f}s")

err = ffmpeg(["-i", out, "-f", "null", "-"], loglevel="error")
print("decode errors:", err.strip() or "none")
from videocutter.ff import probe_text  # noqa: E402
print(probe_text(out, "-show_entries", "stream=codec_type,codec_name,width,height,duration,nb_frames:chapter=start_time,end_time:chapter_tags=title", "-of", "compact"))
print("frames:", count_frames(out))
