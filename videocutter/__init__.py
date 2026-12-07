"""Kaat-Jod Zat-Pat — a small local video editor built on FFmpeg."""
import os

APP_NAME = "Kaat-Jod Zat-Pat"
VERSION = "1.0.0"
DATA_DIR = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "VideoCutter")
os.makedirs(DATA_DIR, exist_ok=True)
