import { desktopCapturer, nativeImage, screen } from "electron";
import { neoConfig } from "../config/neo-config";

export interface ScreenshotResult {
  /** Base64-encoded JPEG (downsampled for pass-1 vision input) */
  data: string;
  /** Display index */
  displayIndex: number;
  /** Display bounds (actual screen pixels, including position offset) */
  bounds: { x: number; y: number; width: number; height: number };
  /** Pixel dimensions of the downsampled JPEG actually sent to the model */
  imageDimensions: { width: number; height: number };
  /**
   * Full-resolution source kept in-memory for second-pass refinement crops.
   * Not serialized over IPC — only used locally in the main process.
   */
  _source?: Electron.NativeImage;
}

// Max edge for pass-1 vision input (default 1568). Higher can trigger
// provider-side downscaling that invalidates coordinates. Overridable via
// NEO_MAX_IMAGE_DIM / NEO_JPEG_QUALITY.
function maxDimension(): number {
  return neoConfig().vision.maxImageDimension;
}
function jpegQuality(): number {
  return neoConfig().vision.jpegQuality;
}

export class ScreenCapture {
  /**
   * Capture all screens. Returns a downsampled JPEG for pass-1 AI input and
   * retains the native-resolution NativeImage on each result for refinement.
   */
  async captureAllScreens(): Promise<ScreenshotResult[]> {
    const displays = screen.getAllDisplays();

    // Ask for the largest native-pixel edge across all displays. Electron will
    // clamp to what the OS provides, so oversized requests are safe.
    const MAX_DIMENSION = maxDimension();
    const JPEG_QUALITY = jpegQuality();
    let maxNativeEdge = MAX_DIMENSION;
    for (const d of displays) {
      const sf = d.scaleFactor || 1;
      maxNativeEdge = Math.max(
        maxNativeEdge,
        Math.ceil(d.bounds.width * sf),
        Math.ceil(d.bounds.height * sf)
      );
    }

    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: maxNativeEdge, height: maxNativeEdge },
    });

    const results: ScreenshotResult[] = [];

    // Correlate desktopCapturer sources with Electron displays by id. The
    // order of `sources` is NOT guaranteed to match `displays` — on Windows
    // it usually does, but Electron docs explicitly warn against relying on
    // it. `source.display_id` is the stringified `display.id` on Win/Mac and
    // empty on Linux, so we fall back to positional matching there.
    // Whether any source exposes display_id. On Linux it's empty across the
    // board, so the warning below only fires on Win/Mac where we actually
    // expect id-based matching to succeed.
    const anyHasDisplayId = sources.some((s) => s.display_id);

    for (let i = 0; i < displays.length; i++) {
      const display = displays[i];
      const matchedById = sources.find(
        (s) => s.display_id && s.display_id === String(display.id)
      );
      if (!matchedById && anyHasDisplayId) {
        console.warn(
          `[screenshot] no desktopCapturer source matched display.id=${display.id} (index ${i}); falling back to positional match. Screenshot may be routed to the wrong monitor.`
        );
      }
      const source = matchedById || sources[i] || sources[0];
      if (!source) continue;
      const full = source.thumbnail;

      if (full.isEmpty()) continue;

      // Build a downsampled copy for pass-1 AI input.
      const fullSize = full.getSize();
      const maxEdge = Math.max(fullSize.width, fullSize.height);
      const downsampled =
        maxEdge > MAX_DIMENSION
          ? full.resize({
              width: Math.round((fullSize.width * MAX_DIMENSION) / maxEdge),
              height: Math.round((fullSize.height * MAX_DIMENSION) / maxEdge),
            })
          : full;
      const downSize = downsampled.getSize();
      const jpeg = downsampled.toJPEG(JPEG_QUALITY);

      results.push({
        data: jpeg.toString("base64"),
        displayIndex: i,
        bounds: display.bounds,
        imageDimensions: { width: downSize.width, height: downSize.height },
        _source: full,
      });
    }

    // Ordering: stays aligned with `screen.getAllDisplays()` so that
    // `results[i]` corresponds to the same display as `overlayWindows[i]`
    // created from the same displays list in index.ts. Downstream code can
    // index into either array by the POINT tag's `screen` field.
    return results;
  }

  /**
   * Capture the primary screen only.
   */
  /**
   * Capture only the display under a desktop DIP point (faster for circle-explain).
   */
  async captureDisplayAt(dipX: number, dipY: number): Promise<ScreenshotResult[]> {
    const all = await this.captureAllScreens();
    if (all.length <= 1) return all;
    const hit = all.find(
      (s) =>
        dipX >= s.bounds.x &&
        dipY >= s.bounds.y &&
        dipX < s.bounds.x + s.bounds.width &&
        dipY < s.bounds.y + s.bounds.height
    );
    return hit ? [hit] : all;
  }

  async capturePrimaryScreen(): Promise<ScreenshotResult | null> {
    const results = await this.captureAllScreens();
    return results[0] || null;
  }

  /**
   * Get cursor position relative to displays.
   */
  getCursorPosition(): { x: number; y: number } {
    return screen.getCursorScreenPoint();
  }
}

/**
 * Map absolute virtual-desktop cursor position into each screenshot's
 * IMAGE pixel space. Only returns screens where the cursor currently lies.
 */
export function mapCursorToScreens(
  cursor: { x: number; y: number },
  screenshots: ScreenshotResult[]
): Array<{
  screen: number;
  imageX: number;
  imageY: number;
  displayX: number;
  displayY: number;
}> {
  const result: Array<{
    screen: number;
    imageX: number;
    imageY: number;
    displayX: number;
    displayY: number;
  }> = [];

  for (let i = 0; i < screenshots.length; i++) {
    const shot = screenshots[i];
    const localX = cursor.x - shot.bounds.x;
    const localY = cursor.y - shot.bounds.y;
    if (
      localX < 0 ||
      localY < 0 ||
      localX >= shot.bounds.width ||
      localY >= shot.bounds.height
    ) {
      continue;
    }
    const imageX = Math.round(
      (localX / shot.bounds.width) * shot.imageDimensions.width
    );
    const imageY = Math.round(
      (localY / shot.bounds.height) * shot.imageDimensions.height
    );
    result.push({
      screen: i,
      imageX: Math.max(0, Math.min(shot.imageDimensions.width - 1, imageX)),
      imageY: Math.max(0, Math.min(shot.imageDimensions.height - 1, imageY)),
      displayX: Math.round(localX),
      displayY: Math.round(localY),
    });
  }

  return result;
}

/**
 * Crop a square region around (cx, cy) for second-pass pointing refinement.
 *
 * (cx, cy) and `size` are expressed in the **downsampled imageDimensions
 * space** (same coordinate space Claude used in the first pass). Internally we
 * crop from the full-res NativeImage (if available) so Claude sees the patch
 * at native display DPI — which is what makes the refinement actually useful.
 *
 * Returns:
 *  - `data`              : base64 JPEG of the crop
 *  - `origin`            : top-left of the crop in imageDimensions space
 *  - `claudeSize`        : pixel size of the JPEG (what Claude will see)
 *  - `pxPerImageDim`     : scale factor from imageDimensions → JPEG pixels
 *                          (refined coords ÷ this = offset in imageDims space)
 */
/**
 * Crop a display-space rectangle (DIP absolute desktop coords → this shot).
 * Used by the configured hold-key + circle explain gesture.
 */
export function cropDisplayRect(
  shot: ScreenshotResult,
  absDip: { x: number; y: number; width: number; height: number }
): { data: string; w: number; h: number } | null {
  const localX = absDip.x - shot.bounds.x;
  const localY = absDip.y - shot.bounds.y;
  // Intersection with this display
  const x0 = Math.max(0, localX);
  const y0 = Math.max(0, localY);
  const x1 = Math.min(shot.bounds.width, localX + absDip.width);
  const y1 = Math.min(shot.bounds.height, localY + absDip.height);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 8 || h < 8) return null;

  const scaleX = shot.imageDimensions.width / shot.bounds.width;
  const scaleY = shot.imageDimensions.height / shot.bounds.height;
  const ix = Math.round(x0 * scaleX);
  const iy = Math.round(y0 * scaleY);
  const iw = Math.max(8, Math.round(w * scaleX));
  const ih = Math.max(8, Math.round(h * scaleY));

  if (shot._source) {
    const source = shot._source;
    const native = source.getSize();
    const rx = native.width / shot.imageDimensions.width;
    const ry = native.height / shot.imageDimensions.height;
    const nx = Math.round(ix * rx);
    const ny = Math.round(iy * ry);
    const nw = Math.min(native.width - nx, Math.round(iw * rx));
    const nh = Math.min(native.height - ny, Math.round(ih * ry));
    if (nw < 4 || nh < 4) return null;
    const cropped = source.crop({ x: nx, y: ny, width: nw, height: nh });
    const jpeg = cropped.toJPEG(neoConfig().vision.jpegQuality);
    const sz = cropped.getSize();
    return { data: jpeg.toString("base64"), w: sz.width, h: sz.height };
  }

  const img = nativeImage.createFromBuffer(Buffer.from(shot.data, "base64"));
  const full = img.getSize();
  const cx = Math.max(0, Math.min(full.width - 1, ix));
  const cy = Math.max(0, Math.min(full.height - 1, iy));
  const cw = Math.min(iw, full.width - cx);
  const ch = Math.min(ih, full.height - cy);
  const cropped = img.crop({ x: cx, y: cy, width: cw, height: ch });
  const jpeg = cropped.toJPEG(neoConfig().vision.jpegQuality);
  const sz = cropped.getSize();
  return { data: jpeg.toString("base64"), w: sz.width, h: sz.height };
}

export function cropScreenshotRegion(
  shot: ScreenshotResult,
  cx: number,
  cy: number,
  size: number
): {
  data: string;
  origin: { x: number; y: number };
  claudeSize: { w: number; h: number };
  pxPerImageDim: number;
} {
  const imgW = shot.imageDimensions.width;
  const imgH = shot.imageDimensions.height;

  if (!shot._source) {
    // Fallback: no native source — crop directly from the downsampled base64.
    const half = Math.floor(size / 2);
    const x = Math.max(0, Math.min(imgW - size, cx - half));
    const y = Math.max(0, Math.min(imgH - size, cy - half));
    const w = Math.min(size, imgW - x);
    const h = Math.min(size, imgH - y);
    const img = nativeImage.createFromBuffer(Buffer.from(shot.data, "base64"));
    const cropped = img.crop({ x, y, width: w, height: h });
    const jpeg = cropped.toJPEG(90);
    return {
      data: jpeg.toString("base64"),
      origin: { x, y },
      claudeSize: { w, h },
      pxPerImageDim: 1,
    };
  }

  const source = shot._source;
  const nativeSize = source.getSize();
  const ratio = nativeSize.width / imgW; // native px per imageDim px

  const nativeCx = cx * ratio;
  const nativeCy = cy * ratio;
  const nativeCropSize = size * ratio;
  const half = nativeCropSize / 2;

  const nx = Math.round(
    Math.max(0, Math.min(nativeSize.width - nativeCropSize, nativeCx - half))
  );
  const ny = Math.round(
    Math.max(0, Math.min(nativeSize.height - nativeCropSize, nativeCy - half))
  );
  const nw = Math.round(Math.min(nativeCropSize, nativeSize.width - nx));
  const nh = Math.round(Math.min(nativeCropSize, nativeSize.height - ny));

  const cropped = source.crop({ x: nx, y: ny, width: nw, height: nh });
  const sz = cropped.getSize();
  const jpeg = cropped.toJPEG(95);

  return {
    data: jpeg.toString("base64"),
    origin: { x: nx / ratio, y: ny / ratio },
    claudeSize: { w: sz.width, h: sz.height },
    pxPerImageDim: ratio,
  };
}
