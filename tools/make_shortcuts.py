"""Put a shortcut to the app on the Desktop and in the Start menu.

Run it yourself from a normal PowerShell window (not from inside another app's sandbox), so the Start-menu
shortcut lands in your real Start menu:

    .venv\\Scripts\\python.exe tools\\make_shortcuts.py

Run it again after the app is renamed or moved; it replaces the old shortcuts.
"""
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from videocutter import APP_NAME  # noqa: E402

OLD_NAMES = ["Video Cutter", "RaHivana Kaat-Jod", "Zat-Pat Kaat-Jod"]  # earlier names, removed so there's only one shortcut


def places():
    desktop = subprocess.run(["powershell", "-NoProfile", "-Command", "[Environment]::GetFolderPath('Desktop')"],
                             capture_output=True, text=True).stdout.strip()
    start = os.path.join(os.environ["APPDATA"], "Microsoft", "Windows", "Start Menu", "Programs")
    return [p for p in (desktop, start) if p and os.path.isdir(p)]


def make(folder):
    for old in OLD_NAMES:
        p = os.path.join(folder, old + ".lnk")
        if old != APP_NAME and os.path.exists(p):
            os.remove(p)
    lnk = os.path.join(folder, APP_NAME + ".lnk")
    pyw = os.path.join(ROOT, ".venv", "Scripts", "pythonw.exe")
    icon = os.path.join(ROOT, "videocutter", "ui", "icon.ico")
    ps = (
        "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); "
        "$s.TargetPath = $env:PYW; $s.Arguments = '\"' + $env:RUN + '\"'; $s.WorkingDirectory = $env:ROOT; "
        "$s.IconLocation = $env:ICON; $s.Description = 'Cut, join and export event videos'; $s.Save()"
    )
    env = dict(os.environ, LNK=lnk, PYW=pyw, RUN=os.path.join(ROOT, "run.py"), ROOT=ROOT, ICON=icon)
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], env=env, check=True)
    return lnk


if __name__ == "__main__":
    for folder in places():
        print("Made", make(folder))
