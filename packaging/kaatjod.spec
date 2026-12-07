# PyInstaller build for the Windows app. Run from the repository root:
#     .venv\Scripts\python.exe -m PyInstaller packaging\kaatjod.spec --noconfirm
# Output: dist\Kaat-Jod\Kaat-Jod.exe (a folder build: starts faster than a single-file exe).
import os

ROOT = os.path.abspath(os.path.join(SPECPATH, ".."))  # noqa: F821 - SPECPATH is set by PyInstaller

a = Analysis(  # noqa: F821
    [os.path.join(ROOT, "run.py")],
    pathex=[ROOT],
    datas=[(os.path.join(ROOT, "videocutter", "ui"), os.path.join("videocutter", "ui"))],
    hiddenimports=["videocutter.server"],
    excludes=["matplotlib", "PIL", "pytest", "IPython"],
    noarchive=False,
)
pyz = PYZ(a.pure)  # noqa: F821
exe = EXE(  # noqa: F821
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Kaat-Jod",
    icon=os.path.join(ROOT, "videocutter", "ui", "icon.ico"),
    version=os.path.join(ROOT, "build", "version_info.txt"),
    console=False,  # a window app: no black console window
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, name="Kaat-Jod", upx=False)  # noqa: F821
