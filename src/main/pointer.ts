/**
 * Neo pointer motion: move the real Windows cursor only.
 *
 * The companion-cursor window follows the OS cursor (one Neo mark).
 * Never paint a second triangle on the fullscreen overlay — that is the
 * duplicate-cursor bug (buddy + overlay at the same place, or stuck mid-circle).
 *
 * Prefer physical screen pixels from native UIA (physCx/physCy) when available —
 * DIP-only moves miss targets on scaled displays and look like "no cursor motion".
 */
import { BrowserWindow } from "electron";
import { neoConfig } from "../config/neo-config";
import {
  dipToPhysical,
  getCursorDip,
  smoothMoveMouse,
  smoothMoveMousePhysical,
} from "./input-control";

export interface FlyOpts {
  label?: string;
  click?: boolean;
  double?: boolean;
  durationMs?: number;
  /** When set, move in native physical pixels (UIA physCx/physCy). */
  physical?: boolean;
  /** @deprecated Overlay fly triangle removed — always a no-op. */
  showOverlay?: boolean;
}

/**
 * Fly the agent pointer to a desktop coordinate.
 * Default space is Electron DIP; pass physical:true for UIA physical pixels.
 */
export async function flyPointerTo(
  x: number,
  y: number,
  opts: FlyOpts = {}
): Promise<void> {
  // Ensure buddy is visible (may have been hidden by older builds mid-flight)
  ensureCompanionBuddyVisible();

  const m = neoConfig().mouse;
  const to = { x: Math.round(x), y: Math.round(y) };

  if (opts.physical) {
    const durationMs =
      opts.durationMs ??
      Math.max(m.minDurationMs, Math.min(m.maxDurationMs, 140 + 80));
    await smoothMoveMousePhysical(to.x, to.y, {
      durationMs,
      click: !!opts.click,
      double: !!opts.double,
    });
  } else {
    const from = getCursorDip();
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const durationMs =
      opts.durationMs ??
      Math.max(m.minDurationMs, Math.min(m.maxDurationMs, 120 + dist * 0.35));

    await smoothMoveMouse(to.x, to.y, {
      durationMs,
      click: !!opts.click,
      double: !!opts.double,
    });
  }

  // Clear any leftover overlay triangle from older builds / circle residual
  clearOverlayPointer();
}

/** Point without click (teaching / highlight). */
export async function pointAt(
  dipX: number,
  dipY: number,
  _label?: string,
  opts?: { physical?: boolean }
): Promise<void> {
  await flyPointerTo(dipX, dipY, { click: false, physical: opts?.physical });
}

/** Fly and left-click. */
export async function clickAt(
  dipX: number,
  dipY: number,
  _label?: string,
  opts?: { physical?: boolean }
): Promise<void> {
  await flyPointerTo(dipX, dipY, { click: true, physical: opts?.physical });
}

/** UIA element centers: always prefer physical pixels from native scan. */
export async function flyToUiaCenter(
  el: { cx: number; cy: number; physCx?: number; physCy?: number },
  opts: FlyOpts = {}
): Promise<void> {
  const hasPhys =
    Number.isFinite(el.physCx) &&
    Number.isFinite(el.physCy) &&
    (el.physCx !== 0 || el.physCy !== 0);
  if (hasPhys) {
    await flyPointerTo(el.physCx as number, el.physCy as number, {
      ...opts,
      physical: true,
    });
  } else {
    await flyPointerTo(el.cx, el.cy, { ...opts, physical: false });
  }
}

function ensureCompanionBuddyVisible(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    const url = win.webContents.getURL();
    if (!url.includes("companion-cursor")) continue;
    try {
      if (!win.isVisible()) win.showInactive();
    } catch {
      /* ignore */
    }
  }
}

/** Hide residual #pointer on overlay windows (no second cursor). */
export function clearOverlayPointer(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    const url = win.webContents.getURL();
    if (!url.includes("overlay") || url.includes("companion-cursor")) continue;
    try {
      win.webContents.send("overlay:clear-pointer");
    } catch {
      /* ignore */
    }
  }
}

export function physicalForLog(dipX: number, dipY: number): string {
  const p = dipToPhysical(dipX, dipY);
  return `DIP(${dipX},${dipY}) phys(${p.x},${p.y})`;
}
