/**
 * Human-like native Windows cursor motion (Bezier path + ease).
 * DIP → physical via Electron screen.dipToScreenPoint.
 *
 * Uses NeoWin32 (idempotent Add-Type) so moves don't break after the first call.
 */
import { screen } from "electron";
import { neoConfig } from "../config/neo-config";
import { getActiveNativeCore } from "./native-core";
import {
  movePathPhysical,
  setCursorPosPhysical,
  tapVk,
  pressChordVks,
  runPsCapture,
} from "./win32";

export function dipToPhysical(dipX: number, dipY: number): { x: number; y: number } {
  // The native mouse calls run inside Windows PowerShell, whose User32
  // coordinates are DPI-virtualized. Electron/UIA coordinates already match
  // that space; scaling them again overshoots on 125%/150% displays.
  return { x: Math.round(dipX), y: Math.round(dipY) };
}

export function getCursorDip(): { x: number; y: number } {
  const p = screen.getCursorScreenPoint();
  return { x: p.x, y: p.y };
}

export function displayLocalToAbsolute(
  screenIndex: number,
  localX: number,
  localY: number
): { x: number; y: number } {
  const displays = screen.getAllDisplays();
  const d = displays[screenIndex] || displays[0] || screen.getPrimaryDisplay();
  return {
    x: Math.round(d.bounds.x + localX),
    y: Math.round(d.bounds.y + localY),
  };
}

export async function moveMouseAbsolute(dipX: number, dipY: number): Promise<void> {
  await smoothMoveMouse(dipX, dipY, { click: false });
}

/**
 * Human-like move in Electron DIP space (legacy / window bounds path).
 */
export async function smoothMoveMouse(
  dipToX: number,
  dipToY: number,
  opts?: { durationMs?: number; click?: boolean; double?: boolean }
): Promise<void> {
  const target = dipToPhysical(dipToX, dipToY);
  const curDip = getCursorDip();
  const from = dipToPhysical(curDip.x, curDip.y);
  await smoothMoveBetween(from, target, opts);
}

/**
 * Human-like move in native physical pixels (UIA phys centers, SetCursorPos space).
 */
export async function smoothMoveMousePhysical(
  physX: number,
  physY: number,
  opts?: { durationMs?: number; click?: boolean; double?: boolean }
): Promise<void> {
  const target = { x: Math.round(physX), y: Math.round(physY) };
  // Prefer native cursor read so path starts from real physical position
  let from = dipToPhysical(getCursorDip().x, getCursorDip().y);
  try {
    const native = getActiveNativeCore();
    if (native) {
      const cur = await native.request<{ x: number; y: number }>(
        "get_cursor_position",
        {},
        1500
      );
      if (cur.success && cur.result) {
        from = { x: cur.result.x, y: cur.result.y };
      }
    }
  } catch {
    /* keep Electron fallback */
  }
  await smoothMoveBetween(from, target, opts);
}

/** Shared Bezier path → MovePath; always ends with a precision snap. */
async function smoothMoveBetween(
  from: { x: number; y: number },
  target: { x: number; y: number },
  opts?: { durationMs?: number; click?: boolean; double?: boolean }
): Promise<void> {
  const dist = Math.hypot(target.x - from.x, target.y - from.y);
  const m = neoConfig().mouse;

  // Snap for tiny moves
  if (dist < 3) {
    await setCursorPosPhysical(target.x, target.y);
    if (opts?.click) {
      await clickAtPhysical(target.x, target.y, opts.double);
    }
    return;
  }

  const steps = Math.max(
    m.minSteps,
    Math.min(m.maxSteps, Math.round(dist / 10) || m.minSteps)
  );
  const durationMs =
    opts?.durationMs ??
    Math.max(m.minDurationMs, Math.min(m.maxDurationMs, 160 + dist * 0.45));

  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const len = Math.max(1, Math.hypot(dx, dy));
  const nx = -dy / len;
  const ny = dx / len;
  const arc = (Math.random() * 0.18 + 0.06) * dist * (Math.random() < 0.5 ? 1 : -1);
  const c1x = from.x + dx * 0.25 + nx * arc * 0.6;
  const c1y = from.y + dy * 0.25 + ny * arc * 0.6;
  const c2x = from.x + dx * 0.75 + nx * arc;
  const c2y = from.y + dy * 0.75 + ny * arc;

  const points: Array<{ x: number; y: number }> = [];
  for (let i = 1; i <= steps; i++) {
    const raw = i / steps;
    const t = raw * raw * (3 - 2 * raw); // smoothstep
    const u = 1 - t;
    const x =
      u * u * u * from.x +
      3 * u * u * t * c1x +
      3 * u * t * t * c2x +
      t * t * t * target.x;
    const y =
      u * u * u * from.y +
      3 * u * u * t * c1y +
      3 * u * t * t * c2y +
      t * t * t * target.y;
    points.push({ x: Math.round(x), y: Math.round(y) });
  }
  points.push({ x: target.x, y: target.y });

  // Native pipe clamps sleepMs to 100; keep per-step delay visible but legal
  const sleepMs = Math.max(4, Math.min(100, Math.round(durationMs / Math.max(1, steps))));

  try {
    await movePathPhysical(points, {
      sleepMs,
      click: !!opts?.click,
      double: !!opts?.double,
    });
  } catch (err) {
    console.warn(
      "[NativeCursor] path failed, snap fallback:",
      err instanceof Error ? err.message : err
    );
    await setCursorPosPhysical(target.x, target.y);
    if (opts?.click) await clickAtPhysical(target.x, target.y, opts?.double);
  }

  // Precision snap
  try {
    await setCursorPosPhysical(target.x, target.y);
  } catch {
    /* ignore */
  }
}

async function clickAtPhysical(
  x: number,
  y: number,
  double?: boolean
): Promise<void> {
  await movePathPhysical([{ x, y }], { sleepMs: 0, click: true, double: !!double });
}

export async function clickAtAbsolute(
  dipX: number,
  dipY: number,
  opts?: { double?: boolean }
): Promise<void> {
  await smoothMoveMouse(dipX, dipY, {
    click: true,
    double: !!opts?.double,
  });
}

export async function closeActiveWindow(): Promise<void> {
  // Alt+F4 via shared win32
  await pressChordVks([0x12, 0x73]); // VK_MENU, VK_F4
}

// re-export for callers that need raw helpers
export { setCursorPosPhysical, tapVk, runPsCapture };
