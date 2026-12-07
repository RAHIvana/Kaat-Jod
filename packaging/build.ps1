<#
Builds the Windows app: dist\Kaat-Jod\ (the program folder), a portable zip, and the installer.

    powershell -ExecutionPolicy Bypass -File packaging\build.ps1 [-FFmpegDir <folder with ffmpeg.exe and ffprobe.exe>]

Needs: Python with PyInstaller (pip install -r packaging\requirements-build.txt) and, for the installer,
Inno Setup 6 (ISCC.exe). Without -FFmpegDir, the FFmpeg found on the PATH is bundled.
#>
param([string]$FFmpegDir = "", [switch]$NoInstaller)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

$version = (Select-String -Path videocutter\__init__.py -Pattern 'VERSION = "([^"]+)"').Matches[0].Groups[1].Value
$py = if (Test-Path .venv\Scripts\python.exe) { ".venv\Scripts\python.exe" } else { "python" }
Write-Host "Building Kaat-Jod Zat-Pat $version"

# Version details shown in the exe's Properties > Details.
New-Item -ItemType Directory -Force build | Out-Null
$n = (($version -split '\.') + @(0, 0, 0))[0..3] -join ', '
@"
VSVersionInfo(
  ffi=FixedFileInfo(filevers=($n), prodvers=($n), mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040904B0', [
      StringStruct('CompanyName', 'Rajul Amin'),
      StringStruct('FileDescription', 'Kaat-Jod Zat-Pat video editor'),
      StringStruct('FileVersion', '$version'),
      StringStruct('InternalName', 'Kaat-Jod'),
      StringStruct('LegalCopyright', 'Copyright 2026 Rajul Amin. PolyForm Noncommercial 1.0.0'),
      StringStruct('OriginalFilename', 'Kaat-Jod.exe'),
      StringStruct('ProductName', 'Kaat-Jod Zat-Pat'),
      StringStruct('ProductVersion', '$version')])]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
"@ | Set-Content -Encoding UTF8 build\version_info.txt

& $py -m PyInstaller packaging\kaatjod.spec --noconfirm --clean --distpath dist --workpath build\pyinstaller
if ($LASTEXITCODE) { throw "PyInstaller failed" }
$app = "dist\Kaat-Jod"

# FFmpeg goes in its own folder next to the exe, with its license (it is a separate GPL program).
if (-not $FFmpegDir) { $FFmpegDir = Split-Path (Get-Command ffmpeg -ErrorAction Stop).Source -Parent }
New-Item -ItemType Directory -Force "$app\ffmpeg" | Out-Null
Copy-Item "$FFmpegDir\ffmpeg.exe", "$FFmpegDir\ffprobe.exe" "$app\ffmpeg\"
$ffRoot = Split-Path $FFmpegDir -Parent
foreach ($f in "LICENSE", "README.txt") {
    if (Test-Path "$ffRoot\$f") { Copy-Item "$ffRoot\$f" "$app\ffmpeg\$f.txt" }
}
@"
FFmpeg is a separate program, included so Kaat-Jod Zat-Pat works without extra downloads.
It is licensed under the GNU GPL; see LICENSE.txt in this folder.
Source code and build information: https://ffmpeg.org/download.html and https://www.gyan.dev/ffmpeg/builds/
"@ | Set-Content -Encoding UTF8 "$app\ffmpeg\ABOUT.txt"
Copy-Item LICENSE.md, README.md, CHANGELOG.md $app

# The bundled FFmpeg must have the graphics-card encoders the app uses.
$enc = & "$app\ffmpeg\ffmpeg.exe" -hide_banner -encoders 2>$null | Out-String
foreach ($e in "h264_qsv", "h264_nvenc", "h264_amf", "hevc_qsv", "libx264") {
    if ($enc -notmatch "\b$e\b") { throw "Bundled FFmpeg has no $e encoder" }
}

$zip = "dist\Kaat-Jod-$version-portable-win64.zip"
if (Test-Path $zip) { Remove-Item $zip }
Compress-Archive -Path $app -DestinationPath $zip -CompressionLevel Optimal
Write-Host "Portable zip: $zip"

if (-not $NoInstaller) {
    $iscc = (Get-Command ISCC.exe -ErrorAction SilentlyContinue).Source
    if (-not $iscc) { $iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1 }
    if (-not $iscc) { throw "Inno Setup 6 (ISCC.exe) not found; install it or pass -NoInstaller" }
    & $iscc /Q "/DAppVersion=$version" packaging\installer.iss
    if ($LASTEXITCODE) { throw "Inno Setup failed" }
    Write-Host "Installer: dist\Kaat-Jod-Setup-$version.exe"
}
