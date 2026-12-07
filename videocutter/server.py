"""Local HTTP server: serves the UI, a JSON API, and preview media (with Range support).

Only answers on 127.0.0.1, checks the Host header, and requires a per-run token on every API/media call,
so web pages open in other browser tabs can't reach it.
"""
import copy
import json
import logging
import mimetypes
import os
import re
import secrets
import subprocess
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import APP_NAME, DATA_DIR, VERSION, analysis, project as P
from .export import Exporter
from .ff import version as ff_version, hw_encoder, hw_kind, HW_KINDS
from .jobs import Jobs
from .media import Media, VIDEO_EXT, AUDIO_EXT, is_media, clean_cache

log = logging.getLogger("videocutter")
UI_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ui")
_dialog_lock = threading.Lock()
SETTINGS = os.path.join(DATA_DIR, "settings.json")
DEFAULT_SETTINGS = {"parallel": 2}  # preview copies made at the same time (1.3x one at a time on Quick Sync)


def _dialog(kind, **kw):
    import tkinter as tk
    from tkinter import filedialog
    with _dialog_lock:
        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        root.update()
        try:
            if kind == "files":
                types = [("Video and audio", " ".join("*" + e for e in sorted(VIDEO_EXT | AUDIO_EXT))), ("All files", "*.*")]
                return list(filedialog.askopenfilenames(parent=root, title=kw.get("title", "Choose files"), filetypes=types))
            if kind == "folder":
                d = filedialog.askdirectory(parent=root, title=kw.get("title", "Choose a folder"))
                return [d] if d else []
            if kind == "open_project":
                f = filedialog.askopenfilename(parent=root, title="Open a project", filetypes=[("Kaat-Jod project", "*.vcut")])
                return [f] if f else []
            if kind == "save":
                f = filedialog.asksaveasfilename(parent=root, title=kw.get("title", "Save as"), initialfile=kw.get("name", ""),
                                                 initialdir=kw.get("dir") or None, defaultextension=kw.get("ext", ".mp4"),
                                                 filetypes=[(kw.get("label", "MP4 video"), "*" + kw.get("ext", ".mp4"))])
                return [f] if f else []
        finally:
            root.destroy()
    return []


def _unique(path):
    base, ext = os.path.splitext(path)
    n = 2
    while os.path.exists(path):
        path = f"{base} ({n}){ext}"
        n += 1
    return path


class App:
    def __init__(self):
        self.token = secrets.token_urlsafe(24)
        self.jobs = Jobs()
        self.project = None
        self.path = None
        self.media = {}
        self.lock = threading.RLock()
        self.last_seen = time.time()
        self.export_job = None
        self.dirty = False  # the project here has edits that aren't in the project file yet
        self.info = {"version": VERSION, "ffmpeg": ff_version(), "qsv": None, "encoder": None}
        threading.Thread(target=self._detect_encoder, daemon=True).start()
        threading.Thread(target=self._clean_cache, daemon=True).start()
        self.load_settings()

    def _clean_cache(self):
        time.sleep(90)  # after start-up work has settled
        keep = {os.path.basename(m.cache) for m in list(self.media.values()) if getattr(m, "cache", None)}
        freed = clean_cache(keep)
        if freed:
            log.info("Cleaned up %.1f GB of old preview copies", freed / 1e9)

    def _detect_encoder(self):
        name = hw_encoder()
        kind = hw_kind(name) if name else None
        self.info.update(qsv=kind == "qsv", encoder={"name": name, "label": HW_KINDS[kind]} if kind else False)
        log.info("Graphics card encoder: %s", name or "none (CPU)")

    # ----- project -----
    def set_project(self, project, path):
        with self.lock:
            for j in list(self.jobs.jobs.values()):
                if j.kind == "media":
                    j.cancel()
            self.project, self.path = project, path
            self.dirty = False
            self.media = {}
            for mid, rec in project["media"].items():
                self._register(mid, rec["path"])
            if path:
                P.remember(path, project)

    def _register(self, mid, path):
        try:
            m = Media(mid, path)
        except Exception as e:
            m = Media.__new__(Media)
            m.id, m.path, m.info, m.pts, m.keys = mid, path, None, None, None
            m.error = f"Can't read this file: {e}"
            m.proxy = {"state": "error", "pct": 0}
            m.wave = {"state": "error", "pct": 0}
        self.media[mid] = m
        if not m.error:
            label = m.info["name"] if m.info else path
            if m.kind == "video" or m.wave["state"] not in ("ready", "none"):
                def quick(job, m=m):
                    if m.kind == "video":
                        m.load_frames()
                    m.build_wave(job)
                self.jobs.submit("media", label, quick, pool="quick")
            if m.proxy["state"] != "ready":
                self._queue_proxy(m)
        return m

    def _timeline_order(self, mid):
        """Preview copies are made in timeline order; files only in the media list come last."""
        pr = self.project
        if not pr or mid not in self.media:
            return 1e9
        for i, c in enumerate(pr["clips"]):
            if c["media"] == mid:
                return i
        return 1000 + list(pr["media"]).index(mid) if mid in pr["media"] else 1e9

    def load_settings(self):
        try:
            with open(SETTINGS, encoding="utf-8") as f:
                self.settings = {**DEFAULT_SETTINGS, **json.load(f)}
        except (OSError, ValueError):
            self.settings = dict(DEFAULT_SETTINGS)
        self.jobs.media_queue.set_limit(self.settings["parallel"])

    def set_settings(self, changes):
        if "parallel" in changes:
            self.settings["parallel"] = min(4, max(1, int(changes["parallel"])))
            self.jobs.media_queue.set_limit(self.settings["parallel"])
        with open(SETTINGS, "w", encoding="utf-8") as f:
            json.dump(self.settings, f)

    def previews_on(self):
        return not self.project or self.project.get("previews", True)

    def _queue_proxy(self, m):
        # Files the window can play as they are wait for "Make preview copies"; the rest always get one.
        if self.previews_on() or not m.playable:
            m.proxy = {"state": "queued", "pct": 0.0}
            m.proxy_job = self.jobs.submit("media", m.info["name"], lambda job, m=m: m.build_proxy(job), pool="media",
                                           order=lambda m=m: self._timeline_order(m.id))
        else:
            m.proxy = {"state": "off", "pct": 0.0}

    def set_previews(self, on):
        with self.lock:
            self.project["previews"] = bool(on)
            for m in self.media.values():
                if m.error or m.proxy["state"] in ("ready", "error"):
                    continue
                if on and m.proxy["state"] == "off":
                    self._queue_proxy(m)
                elif not on and m.playable:
                    job = getattr(m, "proxy_job", None)
                    if job is not None:
                        job.cancel()
                    m.proxy = {"state": "off", "pct": 0.0}
            self.touch()

    # Save model: edits go to a recovery copy (autosave); the project file changes only on Save / Save as.
    def touch(self):
        """The project changed here: mark it unsaved and update the recovery copy."""
        self.dirty = True
        self.write_recovery()

    def write_recovery(self):
        if self.project is not None and self.path and self.dirty:
            P.write_recovery(self.path, self.project)

    def save_file(self):
        if self.project is not None and self.path:
            P.save(self.path, self.project)
            P.drop_recovery(self.path)
            self.dirty = False

    def add_media(self, paths, to_timeline=True):
        files = []
        for p in paths:
            if os.path.isdir(p):
                files += sorted(os.path.join(p, f) for f in os.listdir(p) if is_media(f))
            elif is_media(p):
                files.append(p)
        added, errors = [], []
        with self.lock:
            known = {os.path.normcase(os.path.abspath(r["path"])) for r in self.project["media"].values()}
            new = []
            for f in files:
                if os.path.normcase(os.path.abspath(f)) in known:
                    continue
                mid = "m" + uuid.uuid4().hex[:8]
                m = self._register(mid, f)
                if m.error:
                    errors.append(f"{os.path.basename(f)}: {m.error}")
                    del self.media[mid]
                    continue
                self.project["media"][mid] = {"path": m.path}
                new.append(m)
                added.append(mid)
            if to_timeline:
                vids = [m for m in new if m.kind == "video"]
                vids.sort(key=lambda m: (m.info.get("created") or "", os.path.getmtime(m.path), m.info["name"]))
                for m in vids:
                    self.project["clips"].append({"id": "c" + uuid.uuid4().hex[:8], "media": m.id})
            if added:
                self.touch()
        return added, errors

    def state(self):
        return {"app": APP_NAME, "project": self.project, "path": self.path, "info": self.info,
                "media": {k: m.public() for k, m in self.media.items()}, "jobs": self.jobs.public(),
                "recent": P.recent(), "default_dir": P.DEFAULT_DIR, "settings": self.settings, "dirty": self.dirty}


app = App()


class Handler(BaseHTTPRequestHandler):
    server_version = "KaatJod"

    def log_message(self, fmt, *args):
        pass

    # ----- helpers -----
    def _host_ok(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost")

    def _token_ok(self, qs):
        t = self.headers.get("X-Token") or (qs.get("t") or [""])[0]
        return secrets.compare_digest(t, app.token)

    def _send(self, code, body, ctype="application/json", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _file(self, path, ctype=None):
        if not os.path.isfile(path):
            return self._send(404, {"error": "not found"})
        size = os.path.getsize(path)
        ctype = ctype or mimetypes.guess_type(path)[0] or "application/octet-stream"
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        if rng:
            mm = re.match(r"bytes=(\d*)-(\d*)", rng)
            if mm:
                if mm.group(1):
                    start = int(mm.group(1))
                    end = int(mm.group(2)) if mm.group(2) else size - 1
                else:
                    start = max(0, size - int(mm.group(2)))
            end = min(end, size - 1)
            if start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
        self.send_response(206 if rng else 200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if rng:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(path, "rb") as f:
            f.seek(start)
            left = end - start + 1
            try:
                while left > 0:
                    chunk = f.read(min(1 << 20, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                pass

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    # ----- routing -----
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, {"error": "forbidden"})
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if u.path in ("/", "/index.html"):
            with open(os.path.join(UI_DIR, "index.html"), encoding="utf-8") as f:
                html = f.read().replace("__TOKEN__", app.token)
            return self._send(200, html, "text/html; charset=utf-8")
        if u.path.startswith("/ui/"):
            name = os.path.normpath(u.path[4:]).lstrip("\\/")
            full = os.path.join(UI_DIR, name)
            if not os.path.abspath(full).startswith(UI_DIR) or ".." in name:
                return self._send(404, {"error": "not found"})
            return self._file(full)
        if not self._token_ok(qs):
            return self._send(401, {"error": "missing token"})
        app.last_seen = time.time()
        if u.path == "/api/state":
            return self._send(200, app.state())
        if u.path == "/api/poll":
            return self._send(200, {"media": {k: {"proxy": m.proxy, "wave": m.wave, "duration": m.duration if m.info else 0}
                                              for k, m in app.media.items()}, "jobs": app.jobs.public()})
        mm = re.match(r"^/media/([\w-]+)/(proxy|wave|source)$", u.path)
        if mm:
            m = app.media.get(mm.group(1))
            if not m or m.error:
                return self._send(404, {"error": "unknown media"})
            what = mm.group(2)
            if what == "source":  # the original file, only for files in the project; plays until the copy is ready
                ext = os.path.splitext(m.path)[1].lower()
                ctype = {".mp4": "video/mp4", ".mov": "video/mp4", ".m4v": "video/mp4", ".m4a": "audio/mp4",
                         ".mp3": "audio/mpeg", ".wav": "audio/wav", ".aac": "audio/aac"}.get(ext)
                return self._file(m.path, ctype)
            return self._file(m.proxy_path if what == "proxy" else m.wave_path,
                              "application/octet-stream" if what == "wave" else None)
        return self._send(404, {"error": "not found"})

    def do_POST(self):
        if not self._host_ok():
            return self._send(403, {"error": "forbidden"})
        u = urlparse(self.path)
        if not self._token_ok(parse_qs(u.query)):
            return self._send(401, {"error": "missing token"})
        app.last_seen = time.time()
        try:
            body = self._body()
            fn = ROUTES.get(u.path)
            if not fn:
                return self._send(404, {"error": "not found"})
            return self._send(200, fn(body) or {})
        except Exception as e:
            log.exception("POST %s failed", u.path)
            return self._send(400, {"error": str(e)})


# ----- API -----
def api_new(b):
    name = (b.get("name") or "Untitled project").strip()
    safe = re.sub(r'[<>:"/\\|?*]+', "_", name) or "Untitled project"
    os.makedirs(P.DEFAULT_DIR, exist_ok=True)
    path = _unique(os.path.join(P.DEFAULT_DIR, safe + ".vcut"))
    pr = P.new_project(name)
    pr["export"]["out_path"] = os.path.join(os.path.expanduser("~"), "Videos", safe + ".mp4")
    P.save(path, pr)
    app.set_project(pr, path)
    return app.state()


def api_open(b):
    path = b.get("path") or (_dialog("open_project") or [None])[0]
    if not path:
        return {"cancelled": True}
    app.set_project(P.load(path), path)
    st = app.state()
    st["recovery"] = P.read_recovery(path)  # edits from a session that never saved them
    return st


def _take(b):
    """Adopt the project the window sent (the media list stays owned by the server)."""
    if b.get("project") is not None and app.project is not None:
        pr = b["project"]
        pr["media"] = app.project["media"]
        app.project = pr


def api_autosave(b):
    with app.lock:
        if app.project is None:
            return {"ok": False}
        _take(b)
        if b.get("clean"):  # edits were undone back to what the file has
            app.dirty = False
            if app.path:
                P.drop_recovery(app.path)
        else:
            app.touch()
    return {"ok": True}


def api_save(b):
    with app.lock:
        _take(b)
        name = None
        if b.get("save_as"):
            f = _dialog("save", title="Save project as", name=(app.project.get("name") or "project") + ".vcut",
                        ext=".vcut", label="Kaat-Jod project", dir=os.path.dirname(app.path or "") or P.DEFAULT_DIR)
            if not f:
                return {"cancelled": True}
            if app.path:
                P.drop_recovery(app.path)  # the edits now live in the new copy; the original stays as it was saved
            app.path = f[0]
            name = os.path.splitext(os.path.basename(app.path))[0]
            app.project["name"] = name
        app.save_file()
        if b.get("remember") and app.path:
            P.remember(app.path, app.project, b.get("length"))
    return {"ok": True, "path": app.path, "name": name}


def api_discard(b):
    """Leave without saving: forget the edits (recovery copy too) and close the project."""
    with app.lock:
        if app.path:
            P.drop_recovery(app.path)
        for j in list(app.jobs.jobs.values()):
            if j.kind == "media":
                j.cancel()
        app.project, app.path, app.media, app.dirty = None, None, {}, False
    return {"ok": True}


def api_recovery(b):
    """Use or throw away the recovery copy of the open project."""
    with app.lock:
        rec = P.read_recovery(app.path) if app.path else None
        if not b.get("use") or not rec:
            if app.path:
                P.drop_recovery(app.path)
            return app.state()
        if set(rec["project"]["media"]) == set(app.project["media"]):
            app.project = rec["project"]  # same files: keep their preview jobs running
        else:
            app.set_project(rec["project"], app.path)
        app.dirty = True
    return app.state()


def api_pick(b):
    kind = b.get("what", "files")
    if kind == "save_video":
        cur = b.get("current") or ""
        return {"paths": _dialog("save", title="Save the video as", name=os.path.basename(cur) or "video.mp4",
                                 dir=os.path.dirname(cur) or None)}
    return {"paths": _dialog(kind)}


def api_media_add(b):
    paths = b.get("paths")
    if paths is None:
        paths = _dialog(b.get("pick", "files"))
    added, errors = app.add_media(paths, b.get("timeline", True))
    st = app.state()
    st.update(added=added, errors=errors)
    return st


def api_media_remove(b):
    mid = b["id"]
    with app.lock:
        pr = app.project
        used = any(c["media"] == mid for c in pr["clips"]) or any(r["media"] == mid for r in pr["replacements"])
        if used:
            raise ValueError("This file is still used on the timeline")
        pr["media"].pop(mid, None)
        app.media.pop(mid, None)
        app.touch()
    return app.state()


def api_previews(b):
    app.set_previews(bool(b.get("on", True)))
    return {"previews": app.previews_on(),
            "media": {k: {"proxy": m.proxy} for k, m in app.media.items()}}


def api_settings(b):
    app.set_settings(b)
    return {"settings": app.settings}


def api_quiet(b):
    pr = copy.deepcopy(b.get("project") or app.project)
    db, mn = float(b.get("db", -45)), float(b.get("min", 20))
    job = app.jobs.submit("quiet", "Finding quiet parts", lambda j: analysis.find_quiet(pr, app.media, db, mn, j))
    return {"job": job.id}


def api_scenes(b):
    pr = copy.deepcopy(b.get("project") or app.project)
    job = app.jobs.submit("quiet", "Finding scene changes", lambda j: analysis.find_scenes(pr, app.media, j))
    return {"job": job.id}


def api_sync(b):
    pr = app.project
    clip = next(c for c in pr["clips"] if c["id"] == b["clip"])
    return analysis.match(app.media[clip["media"]], float(b["s"]), float(b["e"]), app.media[b["media"]])


def api_export(b):
    if app.export_job and app.export_job.state in ("queued", "running"):
        raise ValueError("An export is already running")
    pr = copy.deepcopy(b.get("project") or app.project)
    pr["media"] = copy.deepcopy(app.project["media"])
    settings = dict(pr.get("export", {}), **(b.get("settings") or {}))
    job = app.jobs.submit("export", "Export", lambda j: Exporter(pr, app.media, settings, j).run())
    app.export_job = job
    return {"job": job.id}


def api_cancel(b):
    j = app.jobs.get(b["id"])
    if j:
        j.cancel()
    return {"ok": True}


def api_reveal(b):
    p = b.get("path")
    if p and os.path.exists(p):
        subprocess.Popen(["explorer", "/select,", os.path.normpath(p)])
    return {"ok": True}


def api_open_file(b):
    p = b.get("path")
    if p and os.path.exists(p) and os.path.splitext(p)[1].lower() in (".mp4", ".txt"):
        os.startfile(p)  # noqa: S606 - opens with the user's default app
    return {"ok": True}


ROUTES = {
    "/api/project/new": api_new, "/api/project/open": api_open, "/api/project/save": api_save,
    "/api/project/autosave": api_autosave, "/api/project/discard": api_discard, "/api/project/recovery": api_recovery,
    "/api/scenes": api_scenes,
    "/api/pick": api_pick, "/api/media/add": api_media_add, "/api/media/remove": api_media_remove,
    "/api/quiet": api_quiet, "/api/sync": api_sync, "/api/export": api_export, "/api/job/cancel": api_cancel,
    "/api/reveal": api_reveal, "/api/open": api_open_file, "/api/previews": api_previews,
    "/api/settings": api_settings,
}


def serve(port):
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    httpd.daemon_threads = True
    return httpd
