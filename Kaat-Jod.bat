@echo off
rem Starts Kaat-Jod Zat-Pat in its own window. Closing that window stops it.
cd /d "%~dp0"
start "" ".venv\Scripts\pythonw.exe" run.py
