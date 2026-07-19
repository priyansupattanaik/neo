import { screen } from "electron";
import { getActiveNativeCore } from "../main/native-core";
import { scanUiAutomation, UiaElement } from "../main/uia";

export type SpatialReference = "this" | "here" | "there" | "it" | "that-button" | "this-folder" | "current-window" | "current-screen";

export interface ConfirmedSpatialTarget {
  kind: "uia" | "file" | "folder" | "application" | "window" | "region";
  label: string;
  element?: UiaElement;
  value?: string;
  foregroundHwnd: string;
  confirmedAt: number;
}

export interface SpatialContext {
  foregroundProcess: string;
  foregroundWindowTitle: string;
  foregroundHwnd: string;
  displayId: string;
  displayBounds: { x: number; y: number; width: number; height: number };
  cursorX: number;
  cursorY: number;
  cursorRelativeRegion: "top-left" | "top" | "top-right" | "left" | "center" | "right" | "bottom-left" | "bottom" | "bottom-right";
  focusedElement?: UiaElement;
  nearbyElements: UiaElement[];
  lastTarget?: ConfirmedSpatialTarget;
  lastAction?: { description: string; succeeded: boolean; at: number };
  activeTask?: { request: string; step: number; status: string };
  timestamp: number;
}

export interface ReferenceResolution {
  reference?: SpatialReference;
  target?: ConfirmedSpatialTarget;
  requiresClarification: boolean;
  clarification?: string;
}

const MAX_CONTEXT_AGE_MS = 15_000;
let lastTarget: ConfirmedSpatialTarget | undefined;
let lastAction: SpatialContext["lastAction"];

export function confirmSpatialTarget(target: ConfirmedSpatialTarget): void { lastTarget = target; }
export function recordSpatialAction(description: string, succeeded: boolean): void { lastAction = { description, succeeded, at: Date.now() }; }

export async function collectSpatialContext(activeTask?: SpatialContext["activeTask"]): Promise<SpatialContext> {
  const native = getActiveNativeCore();
  const [foreground, cursor, scan] = await Promise.all([
    native?.request<{ hwnd: string; processName: string; title: string }>("get_foreground_window", {}, 1500).catch(() => null),
    native?.request<{ x: number; y: number }>("get_cursor_position", {}, 1500).catch(() => null),
    scanUiAutomation({ maxElements: 120 }).catch(() => ({ elements: [], ms: 0 })),
  ]);
  const point = cursor?.success && cursor.result ? cursor.result : screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const elements = scan.elements || [];
  const nearbyElements = elements
    .filter(element => point.x >= element.x - 48 && point.x <= element.x + element.width + 48 && point.y >= element.y - 48 && point.y <= element.y + element.height + 48)
    .sort((a, b) => distance(point, a) - distance(point, b)).slice(0, 12);
  const hwnd = foreground?.success && foreground.result ? foreground.result.hwnd : "";
  const freshTarget = lastTarget && lastTarget.foregroundHwnd === hwnd && Date.now() - lastTarget.confirmedAt <= MAX_CONTEXT_AGE_MS ? lastTarget : undefined;
  return {
    foregroundProcess: foreground?.success && foreground.result ? foreground.result.processName : "",
    foregroundWindowTitle: foreground?.success && foreground.result ? foreground.result.title : "",
    foregroundHwnd: hwnd,
    displayId: String(display.id), displayBounds: { ...display.bounds }, cursorX: point.x, cursorY: point.y,
    cursorRelativeRegion: region(point, display.bounds), focusedElement: nearbyElements.find(element => contains(point, element)),
    nearbyElements, lastTarget: freshTarget, lastAction, activeTask, timestamp: Date.now(),
  };
}

export function resolveSpatialReference(text: string, context: SpatialContext): ReferenceResolution {
  const reference = detectReference(text);
  if (!reference) return { requiresClarification: false };
  if (Date.now() - context.timestamp > MAX_CONTEXT_AGE_MS) return { reference, requiresClarification: true, clarification: "The screen changed. What should I use?" };
  if (reference === "current-window") return targetOrClarify(reference, context.foregroundHwnd ? { kind: "window", label: context.foregroundWindowTitle || context.foregroundProcess, value: context.foregroundHwnd, foregroundHwnd: context.foregroundHwnd, confirmedAt: context.timestamp } : undefined);
  if (reference === "current-screen") return targetOrClarify(reference, { kind: "region", label: "current screen", value: context.displayId, foregroundHwnd: context.foregroundHwnd, confirmedAt: context.timestamp });
  if (["this", "here", "that-button"].includes(reference)) {
    const underCursor = context.nearbyElements.filter(element => contains({ x: context.cursorX, y: context.cursorY }, element));
    if (underCursor.length === 1) return targetOrClarify(reference, elementTarget(underCursor[0], context));
    if (underCursor.length > 1) return { reference, requiresClarification: true, clarification: "Which item under the cursor do you mean?" };
    if (context.nearbyElements.length === 1) return targetOrClarify(reference, elementTarget(context.nearbyElements[0], context));
    return { reference, requiresClarification: true, clarification: "What near the cursor do you mean?" };
  }
  if (context.lastTarget) return targetOrClarify(reference, context.lastTarget);
  return { reference, requiresClarification: true, clarification: "What does that refer to?" };
}

function detectReference(text: string): SpatialReference | undefined {
  const t = text.toLowerCase();
  if (/\bcurrent window\b/.test(t)) return "current-window";
  if (/\bcurrent screen\b/.test(t)) return "current-screen";
  if (/\bthat button\b/.test(t)) return "that-button";
  if (/\bthis folder\b/.test(t)) return "this-folder";
  for (const ref of ["this", "here", "there", "it"] as const) if (new RegExp(`\\b${ref}\\b`).test(t)) return ref;
  return undefined;
}

function targetOrClarify(reference: SpatialReference, target?: ConfirmedSpatialTarget): ReferenceResolution { return target ? { reference, target, requiresClarification: false } : { reference, requiresClarification: true, clarification: "What does that refer to?" }; }
function elementTarget(element: UiaElement, context: SpatialContext): ConfirmedSpatialTarget { return { kind: "uia", label: element.name || element.type, element, foregroundHwnd: context.foregroundHwnd, confirmedAt: context.timestamp }; }
function contains(point: { x: number; y: number }, e: UiaElement): boolean { return point.x >= e.x && point.x <= e.x + e.width && point.y >= e.y && point.y <= e.y + e.height; }
function distance(point: { x: number; y: number }, e: UiaElement): number { return Math.hypot(point.x - e.cx, point.y - e.cy); }
function region(point: { x: number; y: number }, b: { x: number; y: number; width: number; height: number }): SpatialContext["cursorRelativeRegion"] { const col = Math.min(2, Math.max(0, Math.floor(((point.x - b.x) / Math.max(1, b.width)) * 3))); const row = Math.min(2, Math.max(0, Math.floor(((point.y - b.y) / Math.max(1, b.height)) * 3))); return ([['top-left','top','top-right'],['left','center','right'],['bottom-left','bottom','bottom-right']] as const)[row][col]; }
