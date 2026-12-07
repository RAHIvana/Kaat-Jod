"""Background jobs (preview copies, waveforms, quiet-part scan, export) with progress and cancel."""
import itertools
import logging
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor

from .ff import Cancelled

log = logging.getLogger("videocutter")
_ids = itertools.count(1)


class Job:
    def __init__(self, kind, label):
        self.id = f"j{next(_ids)}"
        self.kind, self.label = kind, label
        self.state, self.pct, self.message = "queued", 0.0, ""
        self.result, self.error = None, None
        self.cancelled, self.proc = False, None
        self.started = self.finished = None

    def cancel(self):
        self.cancelled = True
        p = self.proc
        if p is not None:
            try:
                p.kill()
            except Exception:
                pass

    def public(self):
        return {"id": self.id, "kind": self.kind, "label": self.label, "state": self.state, "pct": round(self.pct, 4),
                "message": self.message, "result": self.result, "error": self.error,
                "elapsed": round((self.finished or time.time()) - self.started, 1) if self.started else 0}


class OrderedQueue:
    """Runs queued work `limit` at a time, always starting the waiting item with the lowest order key
    (for preview copies: the clip's place on the timeline). The limit can change while running."""

    def __init__(self, limit=1):
        self.limit = limit
        self.waiting = []          # [(wrapper, order_fn)]
        self.active = 0
        self.cv = threading.Condition()
        threading.Thread(target=self._loop, name="ordered", daemon=True).start()

    def submit(self, wrapper, order_fn):
        with self.cv:
            self.waiting.append((wrapper, order_fn))
            self.cv.notify()

    def set_limit(self, n):
        with self.cv:
            self.limit = max(1, int(n))
            self.cv.notify()

    def _loop(self):
        while True:
            with self.cv:
                while not self.waiting or self.active >= self.limit:
                    self.cv.wait()
                def key(item):
                    try:
                        return item[1]()
                    except Exception:
                        return 1e9
                item = min(self.waiting, key=key)
                self.waiting.remove(item)
                self.active += 1
            threading.Thread(target=self._run, args=(item[0],), name="media", daemon=True).start()

    def _run(self, wrapper):
        try:
            wrapper()
        finally:
            with self.cv:
                self.active -= 1
                self.cv.notify()


class Jobs:
    def __init__(self):
        # quick: frame index + waveform (seconds per file) so the timeline fills in right away;
        # media: preview copies (minutes per file), in timeline order; work: quiet scan and export.
        self.quick_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="quick")
        self.media_queue = OrderedQueue(limit=2)  # App.load_settings() sets the user's choice
        self.work_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="work")
        self.jobs = {}
        self.lock = threading.Lock()

    def submit(self, kind, label, fn, pool="work", order=None):
        job = Job(kind, label)
        with self.lock:
            self.jobs[job.id] = job
            # keep the list short: drop old finished jobs
            done = [j for j in self.jobs.values() if j.state in ("done", "error", "cancelled")]
            for j in done[:-20]:
                self.jobs.pop(j.id, None)

        def wrapper():
            job.state, job.started = "running", time.time()
            try:
                job.result = fn(job)
                job.state, job.pct = "done", 1.0
            except Cancelled:
                job.state = "cancelled"
            except Exception as e:
                if job.cancelled:
                    job.state = "cancelled"
                else:
                    job.state, job.error = "error", str(e)[-1500:]
                    log.error("job %s failed\n%s", job.label, traceback.format_exc())
            finally:
                job.finished = time.time()

        if pool == "media":
            self.media_queue.submit(wrapper, order or (lambda: 0))
        else:
            (self.quick_pool if pool == "quick" else self.work_pool).submit(wrapper)
        return job

    def get(self, jid):
        return self.jobs.get(jid)

    def public(self):
        with self.lock:
            return [j.public() for j in self.jobs.values() if j.kind != "media"]
