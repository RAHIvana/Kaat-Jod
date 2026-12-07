<p align="center"><img src="docs/banner.png" alt="Kaat-Jod Zat-Pat: free fast video cutter and joiner for Windows" width="820"></p>

<h1 align="center">Kaat-Jod Zat-Pat</h1>

<p align="center"><b>Free, fast video cutter and joiner for Windows.</b><br>
Join clips, cut out the parts you don't want, and export a 2-hour 4K video in minutes, without re-encoding the whole thing.<br>
Mark YouTube chapters while you edit and get a ready-to-paste chapter list for the final video. Runs on your own computer; nothing is uploaded.</p>

<p align="center">
<a href="#install">Install</a> ·
<a href="#features">Features</a> ·
<a href="#youtube-chapters-while-you-edit">YouTube chapters</a> ·
<a href="#how-fast">How fast</a> ·
<a href="#how-to-use-it">How to use it</a> ·
<a href="#faq">FAQ</a>
</p>

<p align="center"><img src="docs/screenshot.png" alt="Kaat-Jod Zat-Pat editor: clips on a timeline with cuts, a replaced part and YouTube chapters" width="900"></p>

**Kaat-Jod** (काट-जोड़ / કાટ-જોડ) means "cut and join". **Zat-Pat** (झट-पट / ઝટ-પટ) means "quick".

It was made for long recordings of family and community events (weddings, school annual days, Diwali and other cultural programs,
concerts) shot on a phone, an action camera or a drone: many clips, lots of dead time between items, and a final video
that should go on YouTube with a chapter for every performance.

## Features

- **Join video clips** from phones, DJI and other cameras into one timeline, in recording order. Drag to reorder.
- **Cut unwanted parts** frame-accurately: mark both ends with `I` and `O`, press `X`. Your original files are never changed.
- **Smart export, very fast**: only a second or so around each cut is re-encoded; everything else is copied untouched,
  so there is no quality loss and a 2-hour 4K video exports in minutes, not hours.
- **Uses your graphics hardware**: Intel Quick Sync (integrated graphics), NVIDIA NVENC and AMD AMF, with the
  processor as a fallback.
- **YouTube chapters while you edit**: press `M` at the start of each item and name it. Export gives you the chapter
  list for the final video, with every time already adjusted for your cuts (see [below](#youtube-chapters-while-you-edit)).
- **Find quiet parts** and **Find scene changes** suggest places to cut. Nothing is cut until you accept a suggestion.
- **Replace picture or sound** for a stretch with another file, for example the sound from a separate audio recorder,
  or the picture from a second camera. One source at a time, never mixed.
- **4K and long videos**: works from small preview copies while you edit, and uses your full-quality originals for export.
- **Never lose work**: Save and Save as, plus a recovery copy of unsaved edits if the window closes.
- **Private**: everything runs on your computer. No account, no upload, no watermark.
- **Free** for personal use and for non-profit groups (see [License](#license)).
- Dark and light themes, a full set of keyboard shortcuts, and layouts for wide and squarer screens.

## YouTube chapters while you edit

Mark chapters as you go, on the raw clips: press `M` where each item starts and type its name. You never work out a
single time yourself.

When you export, Kaat-Jod Zat-Pat works out where every chapter lands in the **final** video, after all your cuts and
joins, and gives you:

- **chapters inside the video file**, so players such as VLC show them;
- **a `- chapters.txt` file** next to the video, ready to paste into the YouTube description. YouTube turns the times
  into chapters on the progress bar.

For example, a 2-hour event with 20 chapters, cut from 8 clips with 29 cuts, gave a list like this:

```
0:00 Welcome
3:28 Lamp lighting
11:34 Opening prayer
20:43 Welcome song
25:21 Solo dance
33:01 Skit
...
1:49:56 Closing
```

Cut something out later or move a clip, and the chapter times follow automatically the next time you export.

## How fast

Measured on a laptop with integrated graphics (Intel Core Ultra 9 285H, Arc 140T graphics, NVMe SSD):

| Project | Source files | Final video | Re-encoded | Export time |
|---|---|---|---|---|
| 4K video project: 8 DJI clips, 29 cuts, 20 chapters | 37 GB, H.264 4K 30 fps | 1 h 59 min, 31 GB | 391 frames (13 s) | **7 min 18 s** |

Smart export re-encoded 13 seconds of a 2-hour video and copied the other 214,507 frames as they were.
Re-encoding the whole video at the same quality would take far longer.

Export modes:

- **Smart** (default): re-encodes only from each cut to the next key frame and copies the rest. Fast and full quality.
- **Re-encode everything**: slowest; use it to change size or format (presets for YouTube 4K and 1080p), or for files Smart can't match.
- **Fast**: nothing re-encoded; cuts snap to the nearest key frame (up to 1-2 s off).

Smart and Fast export work with H.264 and HEVC (H.265) video, which is what almost all phones and cameras record.

## Install

Kaat-Jod Zat-Pat runs on **Windows 10 and 11 (64-bit)**. Everything it needs, including FFmpeg, is in the download.

1. Go to the [latest release](https://github.com/RAHIvana/Kaat-Jod/releases/latest) and download
   **Kaat-Jod-Setup-*version*.exe**.
2. Run it. Windows may show **"Windows protected your PC"** because the installer isn't code-signed yet:
   click **More info**, then **Run anyway**.
3. It installs for your user account (no administrator password needed) and adds Kaat-Jod Zat-Pat to the Start menu,
   and to the Desktop if you tick that box.

The app opens in its own window, using Microsoft Edge (built into Windows) or Google Chrome. Closing the window stops it.

**No installer?** The release also has a **portable zip**: unzip it anywhere and run `Kaat-Jod.exe`.
To uninstall, use **Settings → Apps**; your projects and exported videos are kept.

<details>
<summary>Run from source (for developers)</summary>

1. Install **Python 3.12 or newer** and **FFmpeg** (`winget install Gyan.FFmpeg`).
2. Clone this repository, then in its folder:
   ```powershell
   python -m venv .venv
   .venv\Scripts\pip install -r requirements.txt
   ```
3. Double-click **Kaat-Jod.bat**, or make Desktop and Start-menu shortcuts with
   `.venv\Scripts\python.exe tools\make_shortcuts.py`.

To build the installer yourself: `powershell -File packaging\build.ps1` (needs the tools in `packaging\requirements-build.txt`
and Inno Setup 6). Pushing a version tag builds it on GitHub Actions and attaches it to the release.
</details>

## How to use it

1. **New project** → **Import media**: add the clips from your event. They are placed on the timeline in recording order.
2. Play through. At a part you don't want, press `I` at its start and `O` at its end, then `X` to cut it.
   Or use **Find quiet parts** / **Find scene changes** and accept the suggestions you like.
3. At the start of each item, press `M` and type a chapter name.
4. **Export video**. Pick where to save; Smart mode is the default.
5. Upload to YouTube and paste the contents of `<your video> - chapters.txt` into the description: YouTube turns the
   times into chapters.

Press `?` in the app for all keyboard shortcuts. The main ones:

| Key | Does |
|---|---|
| `Space` | Play / pause |
| `I` / `O` | Mark in / mark out |
| `X` | Cut the marked part |
| `R` | Replace the marked part's picture or sound with another file |
| `M` | Add a chapter here |
| `←` / `→` | One frame back / forward |
| `G` | Go to a time (type `1:30`, `-30`, ...) |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+S` / `Ctrl+Shift+S` | Save / save as a new project |

## FAQ

**Is it really free?** Yes. It is free for personal use and for non-profit organizations such as community groups,
charities and schools. Commercial use needs permission (see [License](#license)).

**Does it upload my videos anywhere?** No. It runs a small app on your own computer and opens it in a browser window.
It only accepts connections from your own computer.

**Does it change my original files?** No. Cuts and chapters are saved in a small project file (`.vcut`); your videos are only read.

**Why is it so much faster than other editors?** Most editors decode and re-encode every frame when they export.
Kaat-Jod Zat-Pat copies the compressed video as it is and re-encodes only the few frames around each cut.

**Does it work without a graphics card?** Yes. It uses the processor when there is no supported graphics hardware; export is slower.

**Does it mix or blend audio?** No, on purpose. Each moment of the final video has picture from one file and sound from one file.
It is built for fast, clean cutting and joining, not for multi-track editing.

**Mac or Linux?** Not yet. Windows only for now; a Mac version is planned.

## Where things are kept

- Projects: `Videos\Video Cutter\*.vcut` (or wherever you choose when saving)
- Preview copies and waveforms: `%LOCALAPPDATA%\VideoCutter\cache`. Copies of files that were deleted or changed, or not used for 45 days, are cleaned up automatically.
- Unsaved edits: `%LOCALAPPDATA%\VideoCutter\recovery`
- Log: `%LOCALAPPDATA%\VideoCutter\log.txt`

## For developers

- Python standard library plus NumPy; the user interface is plain HTML, CSS and JavaScript. FFmpeg does the video work.
- `.venv\Scripts\python.exe run.py --dev` serves on http://127.0.0.1:8790/ without opening a window.
- `.venv\Scripts\python.exe tests\test_export.py <samples folder> <output folder>` checks all three export modes end to end.
- `.venv\Scripts\python.exe tools\make_icon.py [picture.png]` rebuilds the app icons from a square picture (default `docs/icon.png`).
- NVIDIA NVENC and AMD AMF support is written but has not yet been tested on real hardware. Reports are welcome in
  [Issues](https://github.com/RAHIvana/Kaat-Jod/issues).

## License

Kaat-Jod Zat-Pat is **free, source-available software** under the [PolyForm Noncommercial License 1.0.0](LICENSE.md).
You may use, copy and change it for any non-commercial purpose, including personal use and use by charities,
schools, community groups and other non-profit organizations. Commercial use is not allowed without permission
from the author.

FFmpeg is a separate program with its own license; see [ffmpeg.org/legal.html](https://ffmpeg.org/legal.html).

Copyright 2026 Rajul Amin.
