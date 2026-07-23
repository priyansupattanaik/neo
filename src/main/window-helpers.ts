/**
 * Shared BrowserWindow hide/show helpers for capture passes.
 * Keep overlays + companion cursor visible; hide chat/settings only.
 */
import { BrowserWindow } from "electron";

export function hideNeoWindows(bucket: BrowserWindow[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || !win.isVisible()) continue;
    const url = win.webContents.getURL();
    if (url.includes("overlay") || url.includes("companion-cursor")) continue;
    try {
      win.hide();
      bucket.push(win);
    } catch {
      /* ignore */
    }
  }
}

export function restoreWindows(bucket: BrowserWindow[]): void {
  while (bucket.length) {
    const win = bucket.pop();
    if (win && !win.isDestroyed()) {
      try {
        win.showInactive();
      } catch {
        /* ignore */
      }
    }
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}
