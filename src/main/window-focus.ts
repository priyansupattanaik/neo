/**
 * Bring a Windows app window to the foreground (for multi-step automation).
 * Uses user32 via PowerShell — no native addons.
 */
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { getActiveNativeCore } from "./native-core";

export interface FocusResult {
  ok: boolean;
  detail: string;
}

/**
 * Focus the top-level window matching process name and/or title substring.
 */
export async function focusWindow(opts: {
  processName?: string;
  titleHints?: string[];
  timeoutMs?: number;
}): Promise<FocusResult> {
  const processName = (opts.processName || "").replace(/\.exe$/i, "").trim();
  const hints = (opts.titleHints || [])
    .map((h) => h.toLowerCase())
    .filter(Boolean);
  const timeoutMs = opts.timeoutMs ?? 8000;

  if (!processName && hints.length === 0) {
    return { ok: false, detail: "no process or title hints" };
  }

  const native = getActiveNativeCore();
  if (native) {
    try {
      const response = await native.request<{ focused: boolean; processName: string; title: string; hwnd: string; observedHwnd: string }>(
        "focus_window",
        { processName, titleHints: hints, timeoutMs },
        timeoutMs + 1000
      );
      if (!response.success) throw new Error(response.structuredError?.message || "native focus failed");
      return response.result?.focused
        ? { ok: true, detail: `focused ${response.result.processName} - ${response.result.title} (${response.result.hwnd})` }
        : { ok: false, detail: `native focus postcondition failed (observed ${response.result?.observedHwnd || "unknown"})` };
    } catch (error) {
      console.warn("[Neo] Native window focus unavailable; using explicit PowerShell compatibility path:", error instanceof Error ? error.message : error);
    }
  }
  const procLit = processName.replace(/'/g, "''");
  const hintLits = hints.map((h) => `'${h.replace(/'/g, "''")}'`).join(",");

  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$timeoutMs = ${timeoutMs}
$procName = '${procLit}'
$hints = @(${hintLits || ""})
$deadline = [Environment]::TickCount + $timeoutMs

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  public const int SW_RESTORE = 9;
  public static bool ForceForeground(IntPtr hWnd) {
    if (hWnd == IntPtr.Zero) return false;
    if (IsIconic(hWnd)) ShowWindow(hWnd, SW_RESTORE);
    IntPtr fg = GetForegroundWindow();
    uint fgPid; uint fgTid = GetWindowThreadProcessId(fg, out fgPid);
    uint cur = GetCurrentThreadId();
    uint tgtPid; uint tgtTid = GetWindowThreadProcessId(hWnd, out tgtPid);
    if (fgTid != 0 && fgTid != tgtTid) {
      AttachThreadInput(cur, fgTid, true);
      AttachThreadInput(cur, tgtTid, true);
    }
    BringWindowToTop(hWnd);
    bool ok = SetForegroundWindow(hWnd);
    if (fgTid != 0 && fgTid != tgtTid) {
      AttachThreadInput(cur, fgTid, false);
      AttachThreadInput(cur, tgtTid, false);
    }
    return ok || GetForegroundWindow() == hWnd;
  }
}
"@

function Get-CandidateHwnds {
  $list = New-Object System.Collections.Generic.List[object]
  Get-Process | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowHandle -ne 0 } | ForEach-Object {
    $p = $_
    $title = $p.MainWindowTitle
    if ([string]::IsNullOrWhiteSpace($title)) { return }
    $pn = $p.ProcessName.ToLower()
    $tl = $title.ToLower()
    $score = 0
    if ($procName -and $pn -eq $procName.ToLower()) { $score += 50 }
    if ($procName -and $pn.Contains($procName.ToLower())) { $score += 20 }
    foreach ($h in $hints) {
      if ($h -and $tl.Contains($h)) { $score += 30 }
    }
    if ($score -gt 0) {
      $list.Add([pscustomobject]@{ Hwnd = [int64]$p.MainWindowHandle; Title = $title; Process = $p.ProcessName; Score = $score })
    }
  }
  return $list | Sort-Object Score -Descending
}

$result = $null
while ([Environment]::TickCount -lt $deadline) {
  $cands = @(Get-CandidateHwnds)
  if ($cands.Count -gt 0) {
    $best = $cands[0]
    $ok = [WinFocus]::ForceForeground([IntPtr]$best.Hwnd)
    if ($ok) {
      # ASCII only in PS string literals — UTF-8 em-dash breaks Windows PowerShell -File without BOM
      $result = @{ ok = $true; detail = ("focused " + $best.Process + " - " + $best.Title) }
      break
    }
  }
  Start-Sleep -Milliseconds 250
}

if (-not $result) {
  $hintStr = ($hints -join ',')
  $result = @{ ok = $false; detail = "no matching window (process=$procName hints=$hintStr)" }
}
$result | ConvertTo-Json -Compress
`;

  try {
    const out = await runPsCapture(script, timeoutMs + 5000);
    const line = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("{"))
      .pop();
    const parsed = JSON.parse(line || out.trim() || "{}") as {
      ok?: boolean;
      detail?: string;
    };
    return {
      ok: !!parsed.ok,
      detail: parsed.detail || (parsed.ok ? "focused" : "focus failed"),
    };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

function runPsCapture(script: string, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const tmp = path.join(
      os.tmpdir(),
      `neo-focus-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.ps1`
    );
    // UTF-8 BOM so Windows PowerShell 5.x parses the script as UTF-8 (not system ANSI)
    fs.writeFileSync(tmp, "\uFEFF" + script, "utf8");
    execFile(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tmp],
      {
        timeout,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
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
              (err.message || "focus ps failed") +
                (stderr ? ` | ${String(stderr).slice(0, 200)}` : "")
            )
          );
          return;
        }
        resolve(String(stdout || ""));
      }
    );
  });
}
