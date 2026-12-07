"""Preview-copy queue: runs in timeline order, `limit` at a time, and the limit can change while running."""
import os
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from videocutter.jobs import OrderedQueue  # noqa: E402

order, running, peak = [], [0], [0]
lock = threading.Lock()


def work(name, secs=0.15):
    def run():
        with lock:
            running[0] += 1
            peak[0] = max(peak[0], running[0])
        order.append(name)
        time.sleep(secs)
        with lock:
            running[0] -= 1
    return run


timeline = {"clip3": 2, "clip1": 0, "clip2": 1, "media-only": 1000}
q = OrderedQueue(limit=1)
gate = threading.Event()
q.submit(lambda: gate.wait(), lambda: -1)          # occupies the one slot while we queue the rest
time.sleep(0.05)
for name in ("media-only", "clip3", "clip1", "clip2"):  # added in a jumbled order
    q.submit(work(name), lambda n=name: timeline[n])
timeline["clip3"] = -5                              # user drags clip 3 to the front while waiting
gate.set()
time.sleep(1.2)
assert order == ["clip3", "clip1", "clip2", "media-only"], order
assert peak[0] == 1, peak

order.clear(); peak[0] = 0
q.set_limit(2)
for name in ("a", "b", "c", "d"):
    q.submit(work(name, 0.3), lambda: 0)
time.sleep(1.0)
assert peak[0] == 2, peak
print("queue OK: timeline order, follows reordering, one at a time; two at a time after set_limit(2)")
