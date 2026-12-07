"""Start the app: local server + a Chrome/Edge app window. Closing the window stops the app."""
import json
import logging
import os
import socket
import subprocess
import sys
import threading
import time
import webbrowser

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from videocutter import DATA_DIR  # noqa: E402

LOCK = os.path.join(DATA_DIR, "running.json")
logging.basicConfig(filename=os.path.join(DATA_DIR, "log.txt"), level=logging.INFO,
                    format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("videocutter")


BROWSERS = [  # first one installed wins: Chrome, then Edge
    ("chrome", [r"%ProgramFiles%\Google\Chrome\Application\chrome.exe",
                r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe",
                r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"]),
    ("edge", [r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe",
              r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"]),
]


def browser_cmd(url):
    # The window uses its own small profile (not your normal browser profile), so it never
    # asks you to sign in and doesn't mix with your tabs. One profile folder per browser.
    for name, paths in BROWSERS:
        for p in paths:
            exe = os.path.expandvars(p)
            if os.path.exists(exe):
                profile = os.path.join(DATA_DIR, f"window-{name}")
                # The background flags keep playback and the 1-second status check running while minimized.
                return [exe, f"--app={url}", f"--user-data-dir={profile}", "--start-maximized",
                        "--no-first-run", "--no-default-browser-check", "--disable-sync",
                        "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
                        "--disable-backgrounding-occluded-windows",
                        "--disable-features=Translate,SigninInterceptBubble"]
    return None


BREAKAWAY = 0x01000000  # CREATE_BREAKAWAY_FROM_JOB: the window isn't closed with our ffmpeg helpers


def open_window(url):
    """Open the app window. Returns the browser process to watch, or None if it can't be watched."""
    cmd = browser_cmd(url)
    if not cmd:
        webbrowser.open(url)
        return None
    try:
        return subprocess.Popen(cmd, creationflags=BREAKAWAY)
    except OSError:
        return subprocess.Popen(cmd)


def kill_children_on_exit():
    """Put this process in a Windows job that ends every ffmpeg it started when it exits, even after a crash."""
    if os.name != "nt":
        return
    import ctypes
    from ctypes import wintypes as w

    class BASIC(ctypes.Structure):
        _fields_ = [("a", ctypes.c_int64), ("b", ctypes.c_int64), ("LimitFlags", w.DWORD), ("c", ctypes.c_size_t),
                    ("d", ctypes.c_size_t), ("e", w.DWORD), ("f", ctypes.c_size_t), ("g", w.DWORD), ("h", w.DWORD)]

    class EXTENDED(ctypes.Structure):
        _fields_ = [("Basic", BASIC), ("Io", ctypes.c_uint64 * 6), ("m1", ctypes.c_size_t), ("m2", ctypes.c_size_t),
                    ("m3", ctypes.c_size_t), ("m4", ctypes.c_size_t)]

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateJobObjectW.restype = w.HANDLE
    k32.GetCurrentProcess.restype = w.HANDLE
    job = k32.CreateJobObjectW(None, None)
    info = EXTENDED()
    info.Basic.LimitFlags = 0x2000 | 0x800  # KILL_ON_JOB_CLOSE | BREAKAWAY_OK
    ok = job and k32.SetInformationJobObject(w.HANDLE(job), 9, ctypes.byref(info), ctypes.sizeof(info))         and k32.AssignProcessToJobObject(w.HANDLE(job), w.HANDLE(k32.GetCurrentProcess()))
    if not ok:
        log.info("Could not set up helper clean-up (error %s)", ctypes.get_last_error())
    kill_children_on_exit.job = job  # keep the handle open for the life of the process


def already_running():
    try:
        with open(LOCK, encoding="utf-8") as f:
            info = json.load(f)
        with socket.create_connection(("127.0.0.1", info["port"]), timeout=0.5):
            return info
    except (OSError, ValueError, KeyError):
        return None


def free_port(start=8765):
    for port in range(start, start + 50):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("No free port")


def main():
    dev = "--dev" in sys.argv  # developer mode: fixed port, no window, never stops by itself
    info = None if dev else already_running()
    if info:
        open_window(f"http://127.0.0.1:{info['port']}/")
        return
    from videocutter.server import app, serve
    kill_children_on_exit()
    if dev:
        logging.getLogger().addHandler(logging.StreamHandler())
        httpd = serve(8790)  # its own port, so it can run next to the real app (8765+)
        print("Kaat-Jod (dev) at http://127.0.0.1:8790/", flush=True)
        httpd.serve_forever()
        return
    port = free_port()
    httpd = serve(port)
    with open(LOCK, "w", encoding="utf-8") as f:
        json.dump({"port": port, "pid": os.getpid()}, f)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{port}/"
    log.info("App running at %s", url)
    proc = open_window(url)
    started = time.time()
    # Stay alive while the window is open (minimized counts as open) or an export is running.
    # We watch the window's browser process. If there's none to watch (another browser took the page over),
    # we fall back to the window's once-a-second status check.
    app.last_seen = time.time() + 30  # allow time for the window to open
    while True:
        time.sleep(2)
        if app.export_job is not None and app.export_job.state in ("queued", "running"):
            continue
        if proc is not None:
            if proc.poll() is None:
                continue  # window still open
            if time.time() - started < 15:
                proc = None  # ended right away: an already-open browser took the page, so watch the status check
            else:
                if time.time() - app.last_seen > 3:  # let the closing window's last save arrive
                    break
                continue
        if time.time() - app.last_seen > 60:
            break
    log.info("Window closed; stopping")
    try:
        app.write_recovery()  # unsaved edits stay in the recovery copy; the project file isn't touched
    finally:
        for j in list(app.jobs.jobs.values()):
            j.cancel()  # stops any ffmpeg still making preview copies or scanning
        httpd.shutdown()
        try:
            os.remove(LOCK)
        except OSError:
            pass


if __name__ == "__main__":
    main()
