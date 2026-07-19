/**
 * Hold circle modifier *alone* (default: Alt) and draw a brush around UI —
 * release to explain. Neo-style region gesture.
 *
 * Does not arm while Ctrl+Shift (PTT) or other chords are held, and pauses
 * entirely while voice recording is active.
 */
import { BrowserWindow, screen } from "electron";
import { neoConfig } from "../config/neo-config";
import { CompanionManager } from "./companion";
import { keyMonitor } from "./key-monitor";

export type TrailPoint = { x: number; y: number; t: number };

export class CircleExplainService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private active = false;
  private points: TrailPoint[] = [];
  private companion: CompanionManager | null = null;
  private busy = false;
  private lastBroadcast = 0;

  setCompanion(c: CompanionManager): void {
    this.companion = c;
  }

  start(): void {
    const cfg = neoConfig().circleExplain;
    if (!cfg.enabled) {
      console.log("[Neo] Circle-explain disabled (NEO_CIRCLE_EXPLAIN=false)");
      return;
    }
    if (this.timer) return;

    keyMonitor.start();

    const mod = modifierLabel(cfg.modifierVk);
    console.log(
      `[Neo] Circle-explain ON — hold ${mod} alone (not with Shift/Ctrl), brush around UI, release to explain.`
    );

    // ~60fps sample for smooth brush (main still caps via move epsilon)
    const poll = Math.max(12, Math.min(cfg.pollMs, 20));
    this.timer = setInterval(() => {
      void this.tick();
    }, poll);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.active = false;
    this.points = [];
    this.broadcastTrail([], false);
    keyMonitor.stop();
  }

  private tick(): void {
    if (this.busy) return;
    const cfg = neoConfig().circleExplain;
    const armed = keyMonitor.isCircleArmed();
    const pt = screen.getCursorScreenPoint();
    const now = Date.now();

    if (armed) {
      if (!this.active) {
        this.active = true;
        this.points = [];
        const mod = modifierLabel(cfg.modifierVk);
        this.broadcastStage(
          `Circle mode — hold ${mod}, draw around something, release…`
        );
        console.log("[Neo] Circle brush started");
      }

      const last = this.points[this.points.length - 1];
      // Dense sampling for smooth ink (sub-pixel moves still count over time)
      if (
        !last ||
        Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.75 ||
        now - last.t >= 32
      ) {
        this.points.push({ x: pt.x, y: pt.y, t: now });
        if (this.points.length > cfg.maxPoints) {
          this.points = this.points.slice(-cfg.maxPoints);
        }
      }

      // Throttle IPC slightly but keep brush fluid (~50fps max)
      if (now - this.lastBroadcast >= 16) {
        this.lastBroadcast = now;
        this.broadcastTrail(this.points, true);
      }
      return;
    }

    // Not armed — if we were drawing, finish or cancel
    if (this.active) {
      // Modifier still down but not solo (e.g. started holding Shift) → cancel
      if (keyMonitor.isModifierDown()) {
        this.active = false;
        this.points = [];
        this.broadcastTrail([], false);
        this.broadcastStage("");
        console.log("[Neo] Circle brush cancelled (chord)");
        return;
      }

      this.active = false;
      const path = [...this.points];
      this.points = [];
      this.broadcastTrail(path, false);

      const metrics = pathMetrics(path);
      console.log(
        `[Neo] Circle brush end: path=${metrics.length.toFixed(0)}px box=${metrics.boxW.toFixed(0)}x${metrics.boxH.toFixed(0)} pts=${path.length}`
      );

      if (
        metrics.length < cfg.minPathLength ||
        metrics.boxW < cfg.minBoxSize ||
        metrics.boxH < cfg.minBoxSize
      ) {
        this.broadcastStage("Circle was too small — draw a larger loop");
        setTimeout(() => {
          this.broadcastStage("");
          this.broadcastTrail([], false);
        }, 1600);
        return;
      }

      this.busy = true;
      this.broadcastStage("Understanding what you circled…");
      void (async () => {
        try {
          if (!this.companion) throw new Error("companion not ready");
          const answer = await this.companion.explainRegion({
            x: metrics.minX,
            y: metrics.minY,
            width: metrics.boxW,
            height: metrics.boxH,
            path,
          });
          this.broadcastChatAnswer(answer);
          this.broadcastStage("");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn("[Neo] Circle explain failed:", msg);
          this.broadcastChatAnswer(`I couldn't explain that region: ${msg}`);
          this.broadcastStage("");
        } finally {
          this.busy = false;
          setTimeout(
            () => this.broadcastTrail([], false),
            cfg.trailFadeMs + 200
          );
        }
      })();
    }
  }

  private broadcastTrail(points: TrailPoint[], drawing: boolean): void {
    const cfg = neoConfig().circleExplain;
    const displays = screen.getAllDisplays();

    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      const url = win.webContents.getURL();
      if (!url.includes("overlay")) continue;

      const b = win.getBounds();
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
      const d = displays[best];
      if (!d) continue;

      // Map absolute DIP → display-local; keep points that belong on this display
      // Include points slightly outside (edge drawing) with clamp later if needed
      const local = points
        .filter(
          (p) =>
            p.x >= d.bounds.x - 40 &&
            p.y >= d.bounds.y - 40 &&
            p.x < d.bounds.x + d.bounds.width + 40 &&
            p.y < d.bounds.y + d.bounds.height + 40
        )
        .map((p) => ({
          x: p.x - d.bounds.x,
          y: p.y - d.bounds.y,
          t: p.t,
        }));

      try {
        win.webContents.send("overlay:trail", {
          points: local,
          drawing,
          fadeMs: cfg.trailFadeMs,
          color: cfg.trailColor,
          width: cfg.trailWidth,
          hint: drawing
            ? `Brush — release ${modifierLabel(cfg.modifierVk)} to explain`
            : undefined,
        });
      } catch {
        /* ignore */
      }
    }
  }

  private broadcastStage(label: string): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      try {
        win.webContents.send("companion:stage", {
          stage: label ? "thinking" : "done",
          label: label || "",
        });
      } catch {
        /* ignore */
      }
    }
  }

  private broadcastChatAnswer(text: string): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      const url = win.webContents.getURL();
      if (url.includes("chat")) {
        try {
          win.webContents.send("circle:explain", { answer: text });
        } catch {
          /* ignore */
        }
      }
    }
  }
}

function pathMetrics(points: TrailPoint[]): {
  length: number;
  minX: number;
  minY: number;
  boxW: number;
  boxH: number;
} {
  if (!points.length) {
    return { length: 0, minX: 0, minY: 0, boxW: 0, boxH: 0 };
  }
  let length = 0;
  let minX = points[0].x;
  let minY = points[0].y;
  let maxX = points[0].x;
  let maxY = points[0].y;
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(
      points[i].x - points[i - 1].x,
      points[i].y - points[i - 1].y
    );
    minX = Math.min(minX, points[i].x);
    minY = Math.min(minY, points[i].y);
    maxX = Math.max(maxX, points[i].x);
    maxY = Math.max(maxY, points[i].y);
  }
  // Pad for crop so UI chrome near the stroke is included
  // Include nearby answer choices/context; a tight stroke around question text
  // should still capture the content needed to explain or solve it.
  const pad = Math.max(32, Math.min(112, Math.round(Math.max(maxX - minX, maxY - minY) * 0.14)));
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;
  return {
    length,
    minX,
    minY,
    boxW: Math.max(1, maxX - minX),
    boxH: Math.max(1, maxY - minY),
  };
}

function modifierLabel(vk: number): string {
  if (vk === 0x11) return "Ctrl";
  if (vk === 0x12) return "Alt";
  if (vk === 0x10) return "Shift";
  if (vk === 0x14) return "CapsLock";
  return `key 0x${vk.toString(16)}`;
}
