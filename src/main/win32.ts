/**
 * Shared Windows user32 helpers via PowerShell.
 * Critical: Add-Type uses a one-time type name so scripts don't fail after the first run
 * ("type already exists" was killing all subsequent mouse moves).
 */
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { getActiveNativeCore } from "./native-core";

/** Ensure NeoWin32 types exist in this PowerShell process (idempotent). */
const NEO_WIN32_PREAMBLE = `
$ErrorActionPreference = 'Stop'
if (-not ("NeoWin32.User" -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Threading;
namespace NeoWin32 {
  public class User {
    public struct POINT { public int X; public int Y; }
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int d, int extra);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const int MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const int MOUSEEVENTF_LEFTUP = 0x0004;

    public static void MoveAbs(int x, int y) {
      // Physical screen pixels (not DIP)
      SetCursorPos(x, y);
    }

    public static string MovePath(int[] xs, int[] ys, int sleepMs, int doClick, int dbl) {
      if (xs == null || ys == null || xs.Length == 0) return "empty";
      for (int i = 0; i < xs.Length; i++) {
        MoveAbs(xs[i], ys[i]);
        if (sleepMs > 0) Thread.Sleep(sleepMs);
      }
      int lx = xs[xs.Length - 1], ly = ys[ys.Length - 1];
      MoveAbs(lx, ly);
      if (doClick != 0) {
        Thread.Sleep(35);
        mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
        Thread.Sleep(30);
        mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
        if (dbl != 0) {
          Thread.Sleep(55);
          mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
          Thread.Sleep(30);
          mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
        }
      }
      POINT p; GetCursorPos(out p);
      return p.X + "," + p.Y;
    }

    public static bool KeyDown(int vk) {
      return (GetAsyncKeyState(vk) & 0x8000) != 0;
    }

    public static void TapVk(byte vk) {
      keybd_event(vk, 0, 0, UIntPtr.Zero);
      Thread.Sleep(30);
      keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }

    public static void Chord(byte[] keys) {
      for (int i = 0; i < keys.Length; i++) {
        keybd_event(keys[i], 0, 0, UIntPtr.Zero);
        Thread.Sleep(20);
      }
      Thread.Sleep(25);
      for (int i = keys.Length - 1; i >= 0; i--) {
        keybd_event(keys[i], 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        Thread.Sleep(15);
      }
    }
  }
}
"@
}
`;

export async function setCursorPosPhysical(x: number, y: number): Promise<void> {
  const native = getActiveNativeCore();
  if (native) {
    try {
      const response = await native.request("move_pointer", { points: [{ x: Math.round(x), y: Math.round(y) }], sleepMs: 0 });
      if (response.success) return;
      throw new Error(response.structuredError?.message || "native move failed");
    } catch (error) {
      console.warn("[Neo] Native cursor unavailable; using explicit PowerShell compatibility path:", error instanceof Error ? error.message : error);
    }
  }
  await runPsCapture(
    `${NEO_WIN32_PREAMBLE}
[NeoWin32.User]::MoveAbs(${Math.round(x)}, ${Math.round(y)})
'ok'
`
  );
}

export async function movePathPhysical(
  points: Array<{ x: number; y: number }>,
  opts?: { sleepMs?: number; click?: boolean; double?: boolean }
): Promise<string> {
  if (!points.length) return "empty";
  const native = getActiveNativeCore();
  if (native) {
    try {
      const response = await native.request<{ x: number; y: number }>("move_pointer", {
        points: points.map(p => ({ x: Math.round(p.x), y: Math.round(p.y) })),
        sleepMs: opts?.sleepMs ?? 4, click: !!opts?.click, double: !!opts?.double
      }, 30000);
      if (response.success && response.result) return response.result.x + "," + response.result.y;
      throw new Error(response.structuredError?.message || "native path failed");
    } catch (error) {
      console.warn("[Neo] Native cursor path unavailable; using explicit PowerShell compatibility path:", error instanceof Error ? error.message : error);
    }
  }
  const xs = points.map((p) => Math.round(p.x)).join(",");
  const ys = points.map((p) => Math.round(p.y)).join(",");
  const sleepMs = opts?.sleepMs ?? 4;
  const click = opts?.click ? 1 : 0;
  const dbl = opts?.double ? 1 : 0;
  return runPsCapture(
    `${NEO_WIN32_PREAMBLE}
$xs = [int[]]@(${xs})
$ys = [int[]]@(${ys})
[NeoWin32.User]::MovePath($xs, $ys, ${sleepMs}, ${click}, ${dbl})
`
  );
}

/** Bitmask of modifier keys currently down. */
export async function getModifierState(): Promise<{
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
}> {
  const out = await runPsCapture(
    `${NEO_WIN32_PREAMBLE}
$c = [NeoWin32.User]::KeyDown(0x11)
$s = [NeoWin32.User]::KeyDown(0x10)
$a = [NeoWin32.User]::KeyDown(0x12)
Write-Output ("{0}|{1}|{2}" -f $c,$s,$a)
`
  );
  const parts = out.trim().split("|");
  return {
    ctrl: /^true$/i.test(parts[0] || ""),
    shift: /^true$/i.test(parts[1] || ""),
    alt: /^true$/i.test(parts[2] || ""),
  };
}

/** Fast check: only Ctrl (VK_CONTROL = 0x11). */
export async function isCtrlDown(): Promise<boolean> {
  const out = await runPsCapture(
    `${NEO_WIN32_PREAMBLE}
if ([NeoWin32.User]::KeyDown(0x11)) { '1' } else { '0' }
`
  );
  return out.trim() === "1";
}

export async function tapVk(vk: number): Promise<void> {
  const native = getActiveNativeCore();
  if (native) {
    try {
      const response = await native.request("send_hotkey", { keys: [Math.round(vk)] });
      if (response.success) return;
      throw new Error(response.structuredError?.message || "native key failed");
    } catch (error) {
      console.warn("[Neo] Native key unavailable; using explicit PowerShell compatibility path:", error instanceof Error ? error.message : error);
    }
  }
  await runPsCapture(
    `${NEO_WIN32_PREAMBLE}
[NeoWin32.User]::TapVk([byte]${vk})
'ok'
`
  );
}

export async function pressChordVks(vks: number[]): Promise<void> {
  if (!vks.length) return;
  const native = getActiveNativeCore();
  if (native) {
    try {
      const response = await native.request("send_hotkey", { keys: vks.map(v => Math.round(v) & 0xff) });
      if (response.success) return;
      throw new Error(response.structuredError?.message || "native hotkey failed");
    } catch (error) {
      console.warn("[Neo] Native hotkey unavailable; using explicit PowerShell compatibility path:", error instanceof Error ? error.message : error);
    }
  }
  const arr = vks.map((v) => Math.round(v) & 0xff).join(",");
  await runPsCapture(
    `${NEO_WIN32_PREAMBLE}
[NeoWin32.User]::Chord([byte[]]@(${arr}))
'ok'
`
  );
}

export function runPsCapture(script: string, timeoutMs = 30000): Promise<string> {
  return new Promise((resolve, reject) => {
    const tmp = path.join(
      os.tmpdir(),
      `neo-win32-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.ps1`
    );
    // UTF-8 BOM — Windows PowerShell 5.x defaults to system ANSI for -File
    fs.writeFileSync(tmp, "\uFEFF" + script, "utf8");
    execFile(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tmp],
      { timeout: timeoutMs, windowsHide: true, encoding: "utf8", maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* ignore */
        }
        if (err) {
          reject(
            new Error(
              (err.message || "powershell failed") +
                (stderr ? ` | ${String(stderr).slice(0, 240)}` : "")
            )
          );
        } else {
          resolve(String(stdout || "").trim());
        }
      }
    );
  });
}
