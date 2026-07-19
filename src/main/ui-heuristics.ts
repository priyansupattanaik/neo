/**
 * Geometry sanity checks when the VL model places UI in the wrong band.
 * Example bug: "taskbar icon" returned mid-screen y=390 instead of bottom strip.
 *
 * Operates in **image-space** (model coords) first, then optionally display space.
 */

export interface ImagePoint {
  x: number;
  y: number;
  label: string;
  screen: number;
  confidence?: number;
}

/**
 * Correct common VL mistakes using human layout knowledge (Windows desktop).
 */
export function applyImageSpaceHeuristics(
  point: ImagePoint,
  imageW: number,
  imageH: number,
  userQuery: string
): ImagePoint {
  const q = `${userQuery} ${point.label}`.toLowerCase();
  let { x, y } = point;
  x = clamp(Math.round(x), 0, Math.max(0, imageW - 1));
  y = clamp(Math.round(y), 0, Math.max(0, imageH - 1));

  const mentionsTaskbar =
    /\btaskbar\b|\bstart\s*button\b|\bstart\s*menu\b|\bsystem\s*tray\b|\bnotification\s*area\b/.test(
      q
    );
  const mentionsClose =
    /\bclose\b|\b(x)\s*button\b|\bclose\s*button\b|\bdismiss\b/.test(q) &&
    !/\btaskbar\b/.test(q);
  const mentionsTitleBar =
    /\btitle\s*bar\b|\bwindow\s*controls?\b|\bminimize\b|\bmaximize\b/.test(q);

  // Taskbar / tray / Start live in the bottom ~7% of a standard Windows desktop.
  if (mentionsTaskbar) {
    const bandTop = Math.round(imageH * 0.92);
    const bandMid = Math.round(imageH * 0.965);
    if (y < bandTop) {
      console.log(
        `[Heuristics] taskbar y ${y} too high for imageH=${imageH} -> ${bandMid}`
      );
      y = bandMid;
    }
    // Start button is almost always far left on primary taskbar
    if (/\bstart\b/.test(q) && x > imageW * 0.25) {
      const startX = Math.round(imageW * 0.03);
      console.log(`[Heuristics] start x ${x} -> ${startX}`);
      x = startX;
    }
  }

  // Window close (X) is top-right of the focused window chrome — if model
  // dumps it mid-screen, bias toward top-right band (not perfect without UIA).
  if (mentionsClose && y > imageH * 0.25) {
    const topY = Math.round(imageH * 0.03);
    console.log(`[Heuristics] close y ${y} -> ${topY} (title-bar band)`);
    y = topY;
    if (x < imageW * 0.5) {
      x = Math.round(imageW * 0.97);
    }
  }

  if (mentionsTitleBar && y > imageH * 0.2) {
    y = Math.round(imageH * 0.03);
  }

  return { ...point, x, y };
}

/**
 * After scaling to display DIP, re-assert taskbar band in display pixels.
 */
export function applyDisplaySpaceHeuristics(
  point: { x: number; y: number; label: string; screen: number },
  displayW: number,
  displayH: number,
  userQuery: string
): { x: number; y: number; label: string; screen: number } {
  const q = `${userQuery} ${point.label}`.toLowerCase();
  let { x, y } = point;

  if (/\btaskbar\b|\bstart\s*button\b|\bsystem\s*tray\b/.test(q)) {
    const bandTop = Math.round(displayH * 0.92);
    const bandMid = Math.round(displayH * 0.97);
    if (y < bandTop) {
      console.log(
        `[Heuristics/display] taskbar y ${y} -> ${bandMid} (displayH=${displayH})`
      );
      y = bandMid;
    }
    if (/\bstart\b/.test(q) && x > displayW * 0.2) {
      x = Math.round(displayW * 0.025);
    }
  }

  x = clamp(Math.round(x), 0, Math.max(0, displayW - 1));
  y = clamp(Math.round(y), 0, Math.max(0, displayH - 1));
  return { ...point, x, y };
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}
