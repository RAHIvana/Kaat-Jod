"""Project file (.vcut, JSON) and the recent-projects list."""
import hashlib
import json
import os
import time

from . import DATA_DIR

RECENT = os.path.join(DATA_DIR, "recent.json")
RECOVERY_DIR = os.path.join(DATA_DIR, "recovery")  # autosaved edits that are not yet in the project file
DEFAULT_DIR = os.path.join(os.path.expanduser("~"), "Videos", "Video Cutter")


def new_project(name="Untitled project"):
    return {
        "app": "VideoCutter", "version": 1, "name": name,
        "media": {},          # id -> {"path": ...}
        "clips": [],          # timeline order: {"id", "media"}
        "cuts": [],           # {"id", "clip", "s", "e", "note"}  (clip-local seconds)
        "replacements": [],   # {"id", "clip", "s", "e", "kind": sound|picture|both, "media", "at", "how"}
        "chapters": [],       # {"id", "clip", "t", "title"}
        "suggestions": [],    # {"id", "clip", "s", "e", "db"}
        "previews": True,     # make small preview copies for smooth scrubbing
        "export": {"mode": "smart", "preset": "yt4k_h264", "loudnorm": False, "fades": True, "cfr": False,
                   "chapters_txt": True, "out_path": ""},
    }


def load(path):
    with open(path, encoding="utf-8") as f:
        p = json.load(f)
    if p.get("app") != "VideoCutter":
        raise ValueError("This is not a Kaat-Jod project file")
    return _fill(p)


def _fill(p):
    base = new_project()
    for k, v in base.items():
        p.setdefault(k, v)
    for k, v in base["export"].items():
        p["export"].setdefault(k, v)
    return p


def save(path, project):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(project, f, indent=1)
    os.replace(tmp, path)


def recovery_path(path):
    h = hashlib.sha1(os.path.normcase(os.path.abspath(path)).encode("utf-8")).hexdigest()[:16]
    return os.path.join(RECOVERY_DIR, h + ".json")


def write_recovery(path, project):
    save(recovery_path(path), {"path": path, "saved": time.time(), "project": project})


def read_recovery(path):
    """The autosaved copy of this project's edits, if there is one: {"saved": time, "project": {...}}."""
    try:
        with open(recovery_path(path), encoding="utf-8") as f:
            r = json.load(f)
        if os.path.normcase(os.path.abspath(r["path"])) != os.path.normcase(os.path.abspath(path)):
            return None
        r["project"] = _fill(r["project"])
        return r
    except (OSError, ValueError, KeyError, TypeError):
        return None


def drop_recovery(path):
    try:
        os.remove(recovery_path(path))
    except OSError:
        pass


def recent():
    try:
        with open(RECENT, encoding="utf-8") as f:
            items = json.load(f)
    except (OSError, ValueError):
        return []
    return [i for i in items if os.path.exists(i.get("path", ""))]


def remember(path, project, length=None):
    old = [i for i in recent() if os.path.normcase(i["path"]) == os.path.normcase(path)]
    if length is None and old:
        length = old[0].get("length")  # opening a project shouldn't forget its length
    items = [i for i in recent() if os.path.normcase(i["path"]) != os.path.normcase(path)]
    items.insert(0, {"path": path, "name": project.get("name"), "clips": len(project.get("clips", [])),
                     "length": length, "opened": time.time()})
    with open(RECENT, "w", encoding="utf-8") as f:
        json.dump(items[:8], f, indent=1)
