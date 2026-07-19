/**
 * Windows built-in OCR (Windows.Media.Ocr) — free, local.
 * Used when UIA has no useful name for a control the user refers to by visible text.
 */
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { screen } from "electron";

export interface OcrBox {
  text: string;
  /** Absolute DIP center */
  cx: number;
  cy: number;
  w: number;
  h: number;
}

/**
 * OCR the primary (or all) displays. Returns text boxes in absolute DIP.
 */
export async function scanScreenOcr(opts?: {
  maxBoxes?: number;
}): Promise<{ boxes: OcrBox[]; ms: number; error?: string }> {
  const maxBoxes = opts?.maxBoxes ?? 80;
  const t0 = Date.now();
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const targets = displays.length ? displays : [primary];

  const all: OcrBox[] = [];
  for (const d of targets.slice(0, 2)) {
    try {
      const boxes = await ocrDisplayPhysical(
        d.bounds.x,
        d.bounds.y,
        d.bounds.width,
        d.bounds.height,
        d.scaleFactor || 1,
        maxBoxes
      );
      all.push(...boxes);
    } catch (err) {
      console.warn(
        "[OCR] display failed:",
        err instanceof Error ? err.message : err
      );
    }
  }

  const ms = Date.now() - t0;
  console.log(`[OCR] boxes=${all.length} ms=${ms}`);
  return { boxes: all.slice(0, maxBoxes), ms };
}

async function ocrDisplayPhysical(
  dipX: number,
  dipY: number,
  dipW: number,
  dipH: number,
  scaleFactor: number,
  maxBoxes: number
): Promise<OcrBox[]> {
  // Convert DIP bounds to physical for GDI capture
  let physX = Math.round(dipX * scaleFactor);
  let physY = Math.round(dipY * scaleFactor);
  let physW = Math.round(dipW * scaleFactor);
  let physH = Math.round(dipH * scaleFactor);
  try {
    const tl = screen.dipToScreenPoint({ x: dipX, y: dipY });
    const br = screen.dipToScreenPoint({ x: dipX + dipW, y: dipY + dipH });
    physX = Math.round(tl.x);
    physY = Math.round(tl.y);
    physW = Math.max(10, Math.round(br.x - tl.x));
    physH = Math.max(10, Math.round(br.y - tl.y));
  } catch {
    /* use scaled DIP */
  }

  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

$bmp = New-Object System.Drawing.Bitmap ${physW}, ${physH}
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(${physX}, ${physY}, 0, 0, (New-Object System.Drawing.Size(${physW}, ${physH})))
$g.Dispose()

# Downscale huge captures for OCR speed
$maxEdge = 1600
$scale = 1.0
$w = $bmp.Width; $h = $bmp.Height
if ([math]::Max($w,$h) -gt $maxEdge) {
  $scale = $maxEdge / [double][math]::Max($w,$h)
  $nw = [int][math]::Round($w * $scale)
  $nh = [int][math]::Round($h * $scale)
  $small = New-Object System.Drawing.Bitmap $nw, $nh
  $gg = [System.Drawing.Graphics]::FromImage($small)
  $gg.DrawImage($bmp, 0, 0, $nw, $nh)
  $gg.Dispose()
  $bmp.Dispose()
  $bmp = $small
  $w = $nw; $h = $nh
}

$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$bytes = $ms.ToArray()
$ms.Dispose()
$bmp.Dispose()

[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataWriter,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language 'en-US')) }
if ($null -eq $engine) { throw 'OcrEngine unavailable' }

$mem = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
$writer = [Windows.Storage.Streams.DataWriter]::new($mem.GetOutputStreamAt(0))
$writer.WriteBytes($bytes)
Await ($writer.StoreAsync()) ([uint32]) | Out-Null
Await ($writer.FlushAsync()) ([bool]) | Out-Null
$writer.DetachStream() | Out-Null

$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($mem)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

$out = @()
foreach ($line in $result.Lines) {
  $t = $line.Text
  if (-not $t) { continue }
  $wds = $line.Words
  if ($null -eq $wds -or $wds.Count -eq 0) { continue }
  $minX = 1e12; $minY = 1e12; $maxX = -1e12; $maxY = -1e12
  foreach ($wd in $wds) {
    $r = $wd.BoundingRect
    if ($r.X -lt $minX) { $minX = $r.X }
    if ($r.Y -lt $minY) { $minY = $r.Y }
    if (($r.X+$r.Width) -gt $maxX) { $maxX = $r.X+$r.Width }
    if (($r.Y+$r.Height) -gt $maxY) { $maxY = $r.Y+$r.Height }
  }
  # Map from possibly-downscaled bitmap pixels back to physical screen
  $inv = 1.0 / $scale
  $px = ${physX} + (($minX + $maxX)/2.0) * $inv
  $py = ${physY} + (($minY + $maxY)/2.0) * $inv
  $pw = ($maxX - $minX) * $inv
  $ph = ($maxY - $minY) * $inv
  $out += [pscustomobject]@{ text = $t; px = [int]$px; py = [int]$py; pw = [int]$pw; ph = [int]$ph }
  if ($out.Count -ge ${maxBoxes}) { break }
}

$out | ConvertTo-Json -Compress -Depth 4
`;

  const raw = await runPs(script, 25000);
  let rows: Array<Record<string, unknown>> = [];
  try {
    const p = JSON.parse(raw.trim() || "[]");
    rows = Array.isArray(p) ? p : p ? [p] : [];
  } catch {
    const i = raw.indexOf("[");
    if (i >= 0) {
      try {
        rows = JSON.parse(raw.slice(i));
      } catch {
        rows = [];
      }
    }
  }

  const boxes: OcrBox[] = [];
  for (const r of rows) {
    const text = String(r.text || "").trim();
    if (text.length < 2) continue;
    const px = Number(r.px) || 0;
    const py = Number(r.py) || 0;
    const pw = Math.max(4, Number(r.pw) || 20);
    const ph = Math.max(4, Number(r.ph) || 12);
    let cx = px;
    let cy = py;
    try {
      const dip = screen.screenToDipPoint({ x: px, y: py });
      cx = Math.round(dip.x);
      cy = Math.round(dip.y);
    } catch {
      cx = Math.round(px / scaleFactor);
      cy = Math.round(py / scaleFactor);
    }
    boxes.push({
      text,
      cx,
      cy,
      w: Math.round(pw / scaleFactor),
      h: Math.round(ph / scaleFactor),
    });
  }
  return boxes;
}

function runPs(script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const tmp = path.join(
      os.tmpdir(),
      `neo-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.ps1`
    );
    // UTF-8 BOM — Windows PowerShell 5.x defaults to system ANSI for -File
    fs.writeFileSync(tmp, "\uFEFF" + script, "utf8");
    execFile(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tmp],
      {
        timeout: timeoutMs,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* ignore */
        }
        if (err) {
          reject(
            new Error(
              (err.message || "OCR failed") +
                (stderr ? ` | ${String(stderr).slice(0, 200)}` : "")
            )
          );
        } else resolve(String(stdout || ""));
      }
    );
  });
}
