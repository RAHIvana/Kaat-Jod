param([string]$src, [string]$outDir)
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($src)
foreach ($n in 16, 24, 32, 48, 64, 128, 256, 512) {
  $bmp = New-Object System.Drawing.Bitmap $n, $n, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.InterpolationMode = 'HighQualityBicubic'; $g.PixelOffsetMode = 'HighQuality'; $g.CompositingQuality = 'HighQuality'
  # Clip to the rounded tile so stray specks outside the corners are dropped.
  $r = $n * 0.2; $d = $r * 2; $w = $n - 1
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc(0, 0, $d, $d, 180, 90); $path.AddArc($w - $d, 0, $d, $d, 270, 90)
  $path.AddArc($w - $d, $w - $d, $d, $d, 0, 90); $path.AddArc(0, $w - $d, $d, $d, 90, 90); $path.CloseFigure()
  $g.SetClip($path)
  $g.DrawImage($img, 0, 0, $n, $n)
  $g.Dispose()
  $bmp.Save((Join-Path $outDir "icon_$n.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}
$img.Dispose()
