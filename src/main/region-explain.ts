/**
 * Circle-explain: UIA/OCR + crop vision for a brushed screen region.
 * Extracted from CompanionManager so the orchestrator stays thinner.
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
  const uia = await scanUiAutomation({
    maxElements: Math.min(cfg().uia.maxElements, 80),
  });
  const inBox = uia.elements.filter((e) =>
    elementIntersectsBox(e, opts.x, opts.y, opts.width, opts.height)
  );
  const catalog = formatUiaForPrompt(inBox, 18);
  const cleanNames = inBox
    .map((e) => e.name)
    .filter((n) => n && n.length > 1 && !n.startsWith("(") && n.length < 100)
    .slice(0, 12);
  let regionText = cleanNames.join("\n");
  try {
    const ocr = await scanScreenOcr({ maxBoxes: 60 });
    const text = ocr.boxes
      .filter(
        (box) =>
          box.cx >= opts.x &&
          box.cy >= opts.y &&
          box.cx <= opts.x + opts.width &&
          box.cy <= opts.y + opts.height
      )
      .map((box) => box.text)
      .join("\n");
    if (text.trim().length > regionText.length) regionText = text.trim();
  } catch (error) {
    logCrewAgent(
      "Perceive",
      `region OCR unavailable: ${error instanceof Error ? error.message : error}`
    );
  }

  const hidden: BrowserWindow[] = [];
  try {
    hideNeoWindows(hidden);
    await sleep(16);
    const cx = opts.x + opts.width / 2;
    const cy = opts.y + opts.height / 2;
    const shots = await deps.screenCapture.captureDisplayAt(cx, cy);
    restoreWindows(hidden);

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
    if (looksLikeQuestionText(regionText) && localPlanner().status().available) {
      deps.broadcastStage("querying", "Solving visible question locally…");
      answer =
        (await localPlanner()
          .answerText(regionText)
          .catch((error) => {
            logCrewAgent(
              "Plan",
              `local question reasoning unavailable: ${error instanceof Error ? error.message : error}`
            );
            return null;
          })) || "";
    }

    const localShot = crop
      ? {
          ...shot,
          data: crop.data,
          imageDimensions: { width: crop.w, height: crop.h },
          bounds: { x: 0, y: 0, width: crop.w, height: crop.h },
          _source: undefined,
        }
      : shot;
    updateVerificationState({ vlmUsed: true });
    const localAnswer = answer
      ? null
      : await localVlm()
          .query({
            transcript: "Explain the selected screen region.",
            screenshots: [localShot],
            cursorOnScreens: [],
            conversationHistory: [],
            entityMemory: [],
            intent: "chat",
            uiaCatalog: catalog,
            uiaCount: inBox.length,
          })
          .catch((error) => {
            logCrewAgent(
              "Perceive",
              `local VLM region fallback unavailable: ${error instanceof Error ? error.message : error}`
            );
            return null;
          });
    answer = localAnswer?.answer || "";

    if (
      !answer &&
      regionText &&
      regionText.length >= 12 &&
      regionText.length <= 400
    ) {
      const lines = regionText
        .split(/\n+/)
        .map((l) => l.trim())
        .filter((l) => l.length > 2 && l.length < 120)
        .slice(0, 6);
      if (lines.length >= 1 && !looksLikeQuestionText(regionText)) {
        answer = `I've got this: ${lines.join("; ")}. Want me to open one of these?`;
      }
    }

    if (!answer && ai && crop) {
      answer = await ai.describeCrop(
        crop.data,
        crop.w,
        crop.h,
        catalog,
        cleanNames
      );
    } else if (!answer && ai) {
      const grounded = await ai.describeScreen([shot], catalog);
      answer = grounded.answer;
    }

    answer = stripPointTags(answer || "").trim();
    if (
      !answer ||
      isBrokenVisionAnswer(answer) ||
      /circled a section|looking at the crop|bounding box|UI controls list|<think/i.test(
        answer
      )
    ) {
      if (cleanNames.length) {
        answer = `I've got this in view: ${cleanNames.slice(0, 6).join(", ")}. Say the word and I'll open or click it.`;
      } else if (regionText.trim()) {
        answer = `Here's what I can read there: ${regionText
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 240)}. Want me to act on any of it?`;
      } else {
        answer =
          "I'm not getting a clean read on that spot — circle one item a bit tighter and I'll take it from there.";
      }
    }

    // Never fly a second Neo mark into the circle center (duplicate-cursor bug).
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
