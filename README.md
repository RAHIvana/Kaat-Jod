<p align="center"><img src="docs/banner.png" alt="Zat-Pat Kaat-Jod video editor" width="820"></p>

<p align="center"><img src="docs/icon.png" alt="" width="96"></p>

# Kaat-Jod Zat-Pat

A free video editor that runs on your own computer, for event recordings: join phone and DJI segments,
cut out dead time, swap in another file's picture or sound for a stretch, add chapters, and export for YouTube.
Nothing is uploaded.

**Kaat-Jod** (काट-जोड़) means "cut and join". **Zat-Pat** (झट-पट) means "quick".

## What it does

- **Join** all the clips from an event into one timeline, in recording order.
- **Cut** dead time: mark both ends with `I` and `O` (any order), press `X`. Your files are never changed.
- **Find quiet parts** and **Find scene changes** suggest places to cut; nothing is cut until you accept.
- **Replace** a stretch of picture or sound with another file (say, a cleaner audio recorder). One source at a time, never mixed.
- **Chapters** for YouTube, with times worked out after the cuts, and a list ready to paste into the description.
- **Export**: Smart mode re-encodes only a second or so at each cut and copies the rest untouched, so a 2-hour 4K video takes minutes.
- Uses the graphics card to encode when there is one (NVIDIA, AMD or Intel), and the processor otherwise.
- Dark and light themes; layouts for wide (16:9) and squarer (4:3) screens.

## Start it

Double-click **Kaat-Jod Zat-Pat.lnk** in this folder, or **Kaat-Jod.bat**. It opens in its own window;
closing the window stops the app.

To put a shortcut on the Desktop and in the Start menu, run this once from PowerShell in this folder:

```powershell
.venv\Scripts\python.exe tools\make_shortcuts.py
```

## Saving

- **Save** (`Ctrl+S`) writes your edits to the project file. **Save as** (`Ctrl+Shift+S`) makes a new project from them and leaves the original as it was.
- Between saves, edits are kept in a recovery copy. If the window closes before you save, the app offers to bring them back next time you open the project.

## Needs

- Windows 10 or 11 with Google Chrome or Microsoft Edge
- FFmpeg on the PATH (`winget install Gyan.FFmpeg`)
- Python 3.12+ with the venv in `.venv` (`python -m venv .venv`, then `.venv\Scripts\pip install -r requirements.txt`)

## Where things are kept

- Projects: `Videos\Video Cutter\*.vcut` (or wherever you choose when saving)
- Preview copies and waveforms: `%LOCALAPPDATA%\VideoCutter\cache`. Copies of files that were deleted or changed, or not used for 45 days, are cleaned up automatically.
- Unsaved edits: `%LOCALAPPDATA%\VideoCutter\recovery`
- Log: `%LOCALAPPDATA%\VideoCutter\log.txt`

## Export modes

- **Smart** (default): only the frames between each cut and the next key frame are re-encoded; the rest is copied untouched. Fast and full quality.
- **Re-encode everything**: slowest; use it to change size or format, or for files Smart can't match.
- **Fast**: nothing re-encoded; cuts snap to the nearest key frame (up to 1–2 s off).

## For development

- `.venv\Scripts\python.exe run.py --dev` serves on http://127.0.0.1:8790/ with no window.
- `.venv\Scripts\python.exe tests\test_export.py <samples folder> <output folder>` checks all three export modes end to end.
- `.venv\Scripts\python.exe tools\make_icon.py [picture.png]` rebuilds the app icons from a square picture (default `docs/icon.png`).
