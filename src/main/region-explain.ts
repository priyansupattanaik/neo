/**
 * Circle-explain: crop vision first, UIA/OCR only as filtered hints.
 * Never answer an image with a raw label dump (URLs, chrome text, etc.).
 */
import { BrowserWindow } from "electron";
import {
  ScreenCapture,
  cropDisplayRect,
} from "./screenshot";
import {
  NvidiaNimService,
  stripPointTags,
  isBrokenVisionAnswer,
  humanizeCompanionAnswer,
} from "../services/nvidia-nim";
import { localPlanner } from "../services/local-planner";
import { localVlm } from "../services/local-vlm";
import { logCrewAgent } from "../agents/crew";
import {
  formatUiaForPrompt,
  scanUiAutomation,
  UiaElement,
} from "./uia";
import { scanScreenOcr } from "./ocr";
import { neoConfig } from "../config/neo-config";
import { clearOverlayPointer } from "./pointer";
import { updateVerificationState } from "./verification-state";
import { hideNeoWindows, restoreWindows, sleep } from "./window-helpers";

function cfg() {
  return neoConfig();
}

export function looksLikeQuestionText(text: string): boolean {
  const normalized = text.toLowerCase();
  return (
    text.trim().length >= 30 &&
    (normalized.includes("?") ||
      /\b(question|which|what|where|when|who|how)\b/.test(normalized))
  );
}

/** Drop OCR/UIA noise that is not human content (CDN hosts, pure chrome, etc.). */
export function isNoiseRegionLabel(raw: string): boolean {
  const t = (raw || "").trim();
  if (t.length < 2 || t.length > 120) return true;
  if (/^https?:\/\//i.test(t)) return true;
  if (/[a-z0-9-]+\.(googleapis|gstatic|cloudfront|akamaihd|blob\.core\.windows)\./i.test(t))
    return true;
  if (/\bstorage\.googleapis\.com\b/i.test(t)) return true;
  // Bare hostname / path fragments without spaces
  if (!/\s/.test(t) && /\.(com|net|org|io|gov|edu|cdn)(\/|$)/i.test(t)) return true;
  if (!/\s/.test(t) && /^[a-f0-9_-]{16,}$/i.test(t)) return true;
  if (/^(image|graphic|picture|icon|button|link|document|pane|group|list|item)$/i.test(t))
    return true;
  if (/^[\W_]+$/.test(t)) return true;
  return false;
}

export function filterRegionLabels(names: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of names) {
    const t = (n || "").trim().replace(/\s+/g, " ");
    if (!t || isNoiseRegionLabel(t)) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 10) break;
  }
  return out;
}

export function elementIntersectsBox(
  e: UiaElement,
  bx: number,
  by: number,
  bw: number,
  bh: number
): boolean {
  const ex0 = e.x;
  const ey0 = e.y;
  const ex1 = e.x + e.width;
  const ey1 = e.y + e.height;
  const bx1 = bx + bw;
  const by1 = by + bh;
  return ex0 < bx1 && ex1 > bx && ey0 < by1 && ey1 > by;
}

export type RegionExplainDeps = {
  canUseCloud: () => boolean;
  getAI: () => NvidiaNimService;
  screenCapture: ScreenCapture;
  broadcastStage: (stage: string, label: string) => void;
  rememberTurn: (user: string, assistant: string) => Promise<void>;
  finishWithSpeech: (
    answer: string
  ) => Promise<{ answer: string; speaking: boolean }>;
};

/**
 * Explain a screen region the user circled (hold-key + brush trail).
 * Vision on the crop is primary; labels are hints only.
 */
export async function runExplainRegion(
  deps: RegionExplainDeps,
  opts: {
    x: number;
    y: number;
    width: number;
    height: number;
    path?: Array<{ x: number; y: number }>;
  }
): Promise<string> {
  if (!deps.canUseCloud() && !localVlm().status().available) {
    throw new Error(
      "Local vision is not installed. Configure NEO_LLAMA_SERVER and NEO_VLM_MODEL, or explicitly configure a cloud vision provider."
    );
  }

  deps.broadcastStage("querying", "Reading circled area…");

  // Parallel: capture crop + scan labels (labels never become the answer by default)
  const cx = opts.x + opts.width / 2;
  const cy = opts.y + opts.height / 2;
  const hidden: BrowserWindow[] = [];

  let cleanNames: string[] = [];
  let regionText = "";
  let catalog = "";

  try {
    const labelPromise = (async () => {
      try {
        const uia = await scanUiAutomation({
          maxElements: Math.min(cfg().uia.maxElements, 80),
        });
        const inBox = uia.elements.filter((e) =>
          elementIntersectsBox(e, opts.x, opts.y, opts.width, opts.height)
        );
        catalog = formatUiaForPrompt(inBox, 12);
        cleanNames = filterRegionLabels(inBox.map((e) => e.name));
        let text = cleanNames.join("\n");
        try {
          const ocr = await scanScreenOcr({ maxBoxes: 80 });
          const ocrLines = filterRegionLabels(
            ocr.boxes
              .filter(
                (box) =>
                  box.cx >= opts.x &&
                  box.cy >= opts.y &&
                  box.cx <= opts.x + opts.width &&
                  box.cy <= opts.y + opts.height
              )
              .map((box) => box.text)
          );
          if (ocrLines.length) {
            cleanNames = filterRegionLabels([...cleanNames, ...ocrLines]);
            text = cleanNames.join("\n");
          }
        } catch (error) {
          logCrewAgent(
            "Perceive",
            `region OCR unavailable: ${error instanceof Error ? error.message : error}`
          );
        }
        regionText = text;
      } catch (error) {
        logCrewAgent(
          "Perceive",
          `region UIA unavailable: ${error instanceof Error ? error.message : error}`
        );
      }
    })();

    hideNeoWindows(hidden);
    await sleep(16);
    const shots = await deps.screenCapture.captureDisplayAt(cx, cy);
    restoreWindows(hidden);
    await labelPromise;

    const shot =
      shots.find(
        (s) =>
          cx >= s.bounds.x &&
          cy >= s.bounds.y &&
          cx < s.bounds.x + s.bounds.width &&
          cy < s.bounds.y + s.bounds.height
      ) || shots[0];
    if (!shot) throw new Error("Could not capture screen for region.");

    const crop = cropDisplayRect(shot, {
      x: opts.x,
      y: opts.y,
      width: opts.width,
      height: opts.height,
    });

    deps.broadcastStage("querying", "Understanding selection…");
    const ai = deps.canUseCloud() ? deps.getAI() : null;
    let answer = "";

    // Quiz text in OCR only when clearly a question — still after vision if vision fails
    const quizText =
      looksLikeQuestionText(regionText) && regionText.length >= 30
        ? regionText
        : "";

    updateVerificationState({ vlmUsed: true });

    // 1) Cloud crop vision first (best for diagrams / images)
    if (ai && crop) {
      answer = await ai
        .describeCrop(crop.data, crop.w, crop.h, catalog, cleanNames)
        .catch((error) => {
          logCrewAgent(
            "Perceive",
            `describeCrop failed: ${error instanceof Error ? error.message : error}`
          );
          return "";
        });
    }

    // 2) Local VLM on crop if cloud empty
    if (!answer || isBrokenVisionAnswer(answer)) {
      const localShot = crop
        ? {
            ...shot,
            data: crop.data,
            imageDimensions: { width: crop.w, height: crop.h },
            bounds: { x: 0, y: 0, width: crop.w, height: crop.h },
            _source: undefined,
          }
        : shot;
      const localAnswer = await localVlm()
        .query({
          transcript:
            "Explain what is shown in this circled region. Describe the image/diagram/content in plain language. Ignore random URLs and UI chrome.",
          screenshots: [localShot],
          cursorOnScreens: [],
          conversationHistory: [],
          entityMemory: [],
          intent: "chat",
          uiaCatalog: cleanNames.length
            ? `Filtered labels (hints only):\n${cleanNames.map((n, i) => `[${i}] "${n}"`).join("\n")}`
            : undefined,
          uiaCount: cleanNames.length,
        })
        .catch((error) => {
          logCrewAgent(
            "Perceive",
            `local VLM region unavailable: ${error instanceof Error ? error.message : error}`
          );
          return null;
        });
      if (localAnswer?.answer && !isBrokenVisionAnswer(localAnswer.answer)) {
        answer = localAnswer.answer;
      }
    }

    // 3) Quiz solve from OCR when vision still weak but text is a clear question
    if (
      (!answer || isBrokenVisionAnswer(answer) || answer.length < 40) &&
      quizText &&
      localPlanner().status().available
    ) {
      deps.broadcastStage("querying", "Solving visible question…");
      const solved = await localPlanner()
        .answerText(quizText)
        .catch(() => null);
      if (solved && solved.trim().length > 8) answer = solved;
    }

    // 4) Full-screen describe only if crop missing
    if ((!answer || isBrokenVisionAnswer(answer)) && ai && !crop) {
      const grounded = await ai.describeScreen([shot], catalog).catch(() => null);
      if (grounded?.answer) answer = grounded.answer;
    }

    answer = humanizeCompanionAnswer(stripPointTags(answer || "")) || "";

    // Never dump raw OCR/URLs as the primary answer for an image region
    const looksLikeLabelDump =
      !answer ||
      isBrokenVisionAnswer(answer) ||
      /circled a section|looking at the crop|bounding box|UI controls list|<think/i.test(
        answer
      ) ||
      isLabelDumpAnswer(answer, cleanNames);

    if (looksLikeLabelDump) {
      if (cleanNames.length >= 2 && cleanNames.every((n) => n.length < 40)) {
        // Soft last resort: content-ish words only, not hostnames
        const words = cleanNames.filter((n) => !isNoiseRegionLabel(n) && /\s|[A-Za-z]{4,}/.test(n));
        answer = words.length
          ? `I'm having trouble describing that image clearly. The readable labels look like: ${words.slice(0, 5).join(", ")}. Circle a bit larger on the figure itself and I'll try again.`
          : "I'm not getting a clear read of that image — try circling the figure a bit larger (avoid the address bar).";
      } else {
        answer =
          "I'm not getting a clear read of that image — try circling the figure a bit larger (avoid the address bar).";
      }
    }

    clearOverlayPointer();

    await deps.rememberTurn(
      `[circled region ${Math.round(opts.width)}×${Math.round(opts.height)}]`,
      answer
    );

    const spoken = await deps.finishWithSpeech(answer);
    return spoken.answer;
  } finally {
    restoreWindows(hidden);
    deps.broadcastStage("done", "");
  }
}

/** True if the model basically just listed the OCR labels back. */
function isLabelDumpAnswer(answer: string, labels: string[]): boolean {
  if (!answer || labels.length < 2) return false;
  const a = answer.toLowerCase();
  if (!/^(i see|i can read|here's what|looks like)/i.test(answer.trim())) {
    // Still catch "I see A, B, C there" style
    if (!/\bi see\b/i.test(a)) return false;
  }
  let hits = 0;
  for (const l of labels.slice(0, 8)) {
    if (l.length >= 4 && a.includes(l.toLowerCase())) hits++;
  }
  // If most of the answer is just those labels joined
  return hits >= Math.min(3, labels.length) && answer.length < 180;
}
