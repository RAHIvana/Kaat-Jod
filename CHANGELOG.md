# Changelog

## 1.0.0 (2026-12-07)

First public release.

- Join clips into one timeline; reorder by dragging.
- Frame-accurate cuts with mark in / mark out; several cuts can be picked and removed together.
- Smart export: re-encodes only around each cut and copies the rest, using Intel Quick Sync, NVIDIA NVENC or
  AMD AMF when available (NVENC and AMF not yet tested on real hardware). Re-encode everything and Fast modes too.
- YouTube chapters while editing; written into the video and to a `- chapters.txt` list for the YouTube description.
- Find quiet parts and Find scene changes suggestions.
- Replace picture or sound for a stretch with another file.
- Preview copies for smooth 4K editing; the original files are used for export.
- Save, Save as, and a recovery copy of unsaved edits.
- Dark and light themes, keyboard shortcuts, layouts for wide and squarer screens.
