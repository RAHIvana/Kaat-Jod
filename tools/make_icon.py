r"""Make the app icons from one square picture (default: docs/icon.png).

    .venv\Scripts\python.exe tools\make_icon.py [picture.png]

Writes videocutter/ui/icon.png (window and header) and videocutter/ui/icon.ico (shortcuts),
clipped to a rounded tile. Uses Windows' own picture tools, so nothing extra to install.
"""
import os
import shutil
import struct
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SIZES = [16, 24, 32, 48, 64, 128, 256]


def main(src):
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                        os.path.join(ROOT, "tools", "resize_icon.ps1"), "-src", os.path.abspath(src), "-outDir", d], check=True)
        blobs = [open(os.path.join(d, f"icon_{n}.png"), "rb").read() for n in SIZES]
        out, off = [struct.pack("<HHH", 0, 1, len(SIZES))], 6 + 16 * len(SIZES)
        for n, b in zip(SIZES, blobs):
            out.append(struct.pack("<BBBBHHII", n % 256, n % 256, 0, 0, 1, 32, len(b), off))
            off += len(b)
        with open(os.path.join(ROOT, "videocutter", "ui", "icon.ico"), "wb") as f:
            f.write(b"".join(out + blobs))
        shutil.copy(os.path.join(d, "icon_256.png"), os.path.join(ROOT, "videocutter", "ui", "icon.png"))
    print("Icons written to videocutter/ui")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "docs", "icon.png"))
