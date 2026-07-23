/**
 * Neo pointer motion: move the real Windows cursor only.
 *
 * The companion-cursor window follows the OS cursor (one Neo mark).
 * Never paint a second triangle on the fullscreen overlay — that is the
 * duplicate-cursor bug (buddy + overlay at the same place, or stuck mid-circle).
 */
import { BrowserWindow } from "electron";
import { neoConfig } from "../config/neo-config";
import {
  dipToPhysical,
  getCursorDip,
  smoothMoveMouse,
} from "./input-control";

export interface FlyOpts {
  label?: string;
  click?: boolean;
  double?: boolean;
  durationMs?: number;
  /** @deprecated Overlay fly triangle removed — always a no-op. */
  showOverlay?: boolean;
}

/**
 * Fly the agent pointer to a desktop DIP coordinate.
 * Moves the real Windows cursor; companion buddy follows automatically.
 */
export async function flyPointerTo(
  dipX: number,
  dipY: number,
  opts: FlyOpts = {}
): Promise<void> {
  // Ensure buddy is visible (may have been hidden by older builds mid-flight)
  ensureCompanionBuddyVisible();

  const from = getCursorDip();
  const to = { x: Math.round(dipX), y: Math.round(dipY) };
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const m = neoConfig().mouse;

  const durationMs =
    opts.durationMs ??
    Math.max(m.minDurationMs, Math.min(m.maxDurationMs, 120 + dist * 0.35));

  await smoothMoveMouse(to.x, to.y, {
    durationMs,
    click: !!opts.click,
    double: !!opts.double,
  });

  // Clear any leftover overlay triangle from older builds / circle residual
  clearOverlayPointer();
}

/** Point without click (teaching / highlight). */
export async function pointAt(
  dipX: number,
  dipY: number,
  _label?: string
): Promise<void> {
  await flyPointerTo(dipX, dipY, { click: false });
}

/** Fly and left-click. */
export async function clickAt(
  dipX: number,
  dipY: number,
  _label?: string
): Promise<void> {
  await flyPointerTo(dipX, dipY, { click: true });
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
