/**
 * Neo-style agent pointer: human-like Bezier flight of the native cursor
 * + animated triangle on the fullscreen overlay (rotation along path).
 */
import { BrowserWindow, screen } from "electron";
import { neoConfig } from "../config/neo-config";
import {
  dipToPhysical,
  getCursorDip,
  smoothMoveMouse,
} from "./input-control";

export interface FlyPoint {
  /** Absolute desktop DIP */
  x: number;
  y: number;
  /** Degrees — tip points along travel direction */
  rot?: number;
}

export interface FlyOpts {
  label?: string;
  click?: boolean;
  double?: boolean;
  durationMs?: number;
  /** Show overlay triangle animation (default true) */
  showOverlay?: boolean;
}

/**
 * Fly the agent pointer to a desktop DIP coordinate.
 * Moves the real Windows cursor and animates the Neo triangle overlay.
 */
export async function flyPointerTo(
  dipX: number,
  dipY: number,
  opts: FlyOpts = {}
): Promise<void> {
  const from = getCursorDip();
  const to = { x: Math.round(dipX), y: Math.round(dipY) };
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const m = neoConfig().mouse;

  const durationMs =
    opts.durationMs ??
    Math.max(m.minDurationMs, Math.min(m.maxDurationMs, 200 + dist * 0.55));

  const path = buildHumanPath(from, to, {
    steps: Math.max(
      m.minSteps,
      Math.min(m.maxSteps, Math.round(dist / 8) || m.minSteps)
    ),
  });

  if (opts.showOverlay !== false) {
    broadcastFly(path, {
      label: opts.label,
      durationMs,
      click: !!opts.click,
    });
  }

  // Native OS cursor — same human path
  await smoothMoveMouse(to.x, to.y, {
    durationMs,
    click: !!opts.click,
    double: !!opts.double,
  });

  // Settle pulse on overlay
  if (opts.showOverlay !== false) {
    broadcastFlySettle(to.x, to.y, opts.label, !!opts.click);
  }
}

/** Point without click (teaching / highlight). */
export async function pointAt(
  dipX: number,
  dipY: number,
  label?: string
): Promise<void> {
  await flyPointerTo(dipX, dipY, { label, click: false });
}

/** Fly and left-click. */
export async function clickAt(
  dipX: number,
  dipY: number,
  label?: string
): Promise<void> {
  await flyPointerTo(dipX, dipY, { label, click: true });
}

function buildHumanPath(
  from: { x: number; y: number },
  to: { x: number; y: number },
  opts: { steps: number }
): FlyPoint[] {
  const steps = Math.max(8, opts.steps);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.max(1, Math.hypot(dx, dy));
  const nx = -dy / dist;
  const ny = dx / dist;
  // Gentle arc (human wrist) — pointer stays upright, no visual "tail"
  const arc =
    (Math.random() * 0.18 + 0.06) * dist * (Math.random() < 0.5 ? 1 : -1);
  const c1x = from.x + dx * 0.2 + nx * arc * 0.7;
  const c1y = from.y + dy * 0.2 + ny * arc * 0.7;
  const c2x = from.x + dx * 0.72 + nx * arc * 0.35;
  const c2y = from.y + dy * 0.72 + ny * arc * 0.35;

  const pts: FlyPoint[] = [];
  for (let i = 1; i <= steps; i++) {
    const raw = i / steps;
    const t =
      raw < 0.7
        ? (raw / 0.7) * (raw / 0.7) * (3 - 2 * (raw / 0.7)) * 0.7
        : 0.7 + (1 - Math.pow(1 - (raw - 0.7) / 0.3, 2)) * 0.3;
    const u = 1 - t;
    const x =
      u * u * u * from.x +
      3 * u * u * t * c1x +
      3 * u * t * t * c2x +
      t * t * t * to.x;
    const y =
      u * u * u * from.y +
      3 * u * u * t * c1y +
      3 * u * t * t * c2y +
      t * t * t * to.y;
    pts.push({ x: Math.round(x), y: Math.round(y), rot: 0 });
  }
  pts.push({ x: to.x, y: to.y, rot: 0 });
  return pts;
}

function broadcastFly(
  path: FlyPoint[],
  meta: { label?: string; durationMs: number; click: boolean }
): void {
  const displays = screen.getAllDisplays();
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    const url = win.webContents.getURL();
    if (!url.includes("overlay") && !url.includes("companion-cursor")) continue;

    const b = win.getBounds();
    // Match display for overlay windows; companion-cursor gets absolute→local of nearest
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < displays.length; i++) {
      const d = displays[i];
      const dist = Math.abs(b.x - d.bounds.x) + Math.abs(b.y - d.bounds.y);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    const d = displays[best] || displays[0];
    if (!d) continue;

    const isCompanion = url.includes("companion-cursor");
    const local = path.map((p) => ({
      x: isCompanion ? p.x : p.x - d.bounds.x,
      y: isCompanion ? p.y : p.y - d.bounds.y,
      rot: p.rot,
    }));

    // For companion small window, send absolute screen coords for main to setBounds
    try {
      win.webContents.send("overlay:fly", {
        points: local,
        absolute: path,
        label: meta.label,
        durationMs: meta.durationMs,
        click: meta.click,
        mode: isCompanion ? "companion" : "overlay",
      });
    } catch {
      /* ignore */
    }
  }
}

function broadcastFlySettle(
  dipX: number,
  dipY: number,
  label?: string,
  click?: boolean
): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    const url = win.webContents.getURL();
    if (!url.includes("overlay") && !url.includes("companion-cursor")) continue;
    try {
      win.webContents.send("overlay:fly-settle", {
        x: dipX,
        y: dipY,
        label,
        click: !!click,
      });
    } catch {
      /* ignore */
    }
  }
}

export function physicalForLog(dipX: number, dipY: number): string {
  const p = dipToPhysical(dipX, dipY);
  return `DIP(${dipX},${dipY}) phys(${p.x},${p.y})`;
}
