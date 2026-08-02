import { SettingsStore } from "../main/settings";
import { ScreenshotResult } from "../main/screenshot";
import {
  DEFAULT_GROQ_VISION_MODEL,
  DEFAULT_VISION_MODEL,
  GROQ_BASE_URL,
  NIM_BASE_URL,
  VisionBackend,
  groqVisionFallbackChain,
  visionFallbackChain,
  warnIfProbablyTextOnly,
} from "./vision-models";

/** One remembered target from a prior turn (image-space coords). */
export interface RememberedEntity {
  id: string;
  label: string;
  screen: number;
  x: number;
  y: number;
  query: string;
}

export interface CursorOnScreen {
  screen: number;
  imageX: number;
  imageY: number;
  displayX: number;
  displayY: number;
}

export interface ConversationEntry {
  role: "user" | "assistant";
  content: string;
}

export interface GroundedTarget {
  screen: number;
  x: number;
  y: number;
  label: string;
  matchReason: string;
  confidence: number;
}

export type GroundingStatus =
  | "found"
  | "describe"
  | "ambiguous"
  | "not_found"
  | "chat";

export type GroundingAction = "none" | "point" | "click";

export interface GroundedResponse {
  /** User-facing answer (no coordinate tags). */
  answer: string;
  status: GroundingStatus;
  /** What the Action agent should do with targets. */
  action: GroundingAction;
  /** Targets in IMAGE pixel space of the matching screenshot. */
  targets: GroundedTarget[];
  /** Short internal reasoning for logs / debugging. */
  reasoning: string;
  /** Candidates the model considered (helps catch wrong-row picks). */
  candidatesConsidered: string[];
  /** Raw model text (for logging). */
  rawText: string;
  /** Optional UI Automation element id chosen by the model. */
  elementId?: number | null;
}

export interface GroundedQueryParams {
  transcript: string;
  screenshots: ScreenshotResult[];
  /** Cursor mapped into each screen's image space (only screens the cursor is on). */
  cursorOnScreens: CursorOnScreen[];
  conversationHistory: ConversationEntry[];
  /** Recent grounded entities for follow-ups like "that one". */
  entityMemory: RememberedEntity[];
  /**
   * Durable memory block (facts, summary, FTS hits).
   * Models must use only when relevant — never invent missing facts.
   */
  memoryContext?: string;
  /** Intent from free router agent (describe | find | click | chat). */
  intent?: "describe" | "find" | "click" | "chat";
  /**
   * Preformatted UI Automation candidates (real control names + centers).
   * When present, model should pick element id rather than inventing coords.
   */
  uiaCatalog?: string;
  /** If set, model may return element_id to bind to this list. */
  uiaCount?: number;
}

/**
 * Shared companion voice for every user-facing model answer.
 * Designed for spoken Cartesia delivery: short, human, first-person.
 */
export const NEO_COMPANION_PERSONA = `You are Neo — a calm, capable Windows screen companion.

OUTPUT RULES (absolute):
- Your entire message is the final words spoken to the human. Nothing else.
- Never write plans, outlines, drafts, checklists, or meta notes.
- Forbidden phrases: "Formulate the response", "Draft the response", "Identify the main subject", "Neo persona", "Start directly", "Step 1", "Output format", "System prompt", "As an AI".
- No markdown headings, no bold step labels, no bullet planning — plain spoken sentences only.

Voice:
- First person as Neo. Call them "you" — never "the user".
- Warm, brief, confident. Contractions. 1–4 short sentences unless they need more.
- Lead with the useful fact. No preambles.

Truth:
- Only claim what you can see or what MEMORY lists.
- If unsure, say so once. Never invent UI, files, or past prefs.
- Never dump UIA lists, coordinates, JSON, or think tags.`;

/** How durable memory must be used when present in a prompt. */
export const NEO_MEMORY_RULES = `MEMORY rules: Prefer current screen and this request over old turns. Use listed facts only when relevant. If memory conflicts with the screen, trust the screen. Never invent preferences or names not listed.`;

const META_LEAK =
  /the user (has )?(circled|selected|drawn)|looking at (the )?(crop|image|screenshot|full image|bounding box)|wait,? looking|let me (look|re-examine|examine)|cropped region|UI controls list|re-examine the|circled a section|how the region was/i;

/** Model "thinking out loud" / instruction-following drafts that must never reach chat or TTS. */
const PLANNING_LEAK =
  /formulate (the )?response|draft (the )?response|neo persona|identify the main subject|start directly|output rules|output format|system prompt|as (an? )?assistant,? i|i need to (describe|explain|answer|formulate|draft)|let me (structure|draft|formulate|outline)|step[- ]by[- ]step (plan|outline|response)|here(?:'s| is) (?:my |the )?(?:plan|draft|outline)/i;

/** Format durable recall for model injection (not as fake chat turns). */
export function formatMemoryContext(block: string | undefined | null): string {
  const t = (block || "").trim();
  if (!t) return "";
  return `${NEO_MEMORY_RULES}\n\nMEMORY:\n${t}`.slice(0, 4500);
}

/** True when text is model planning / instruction echo, not a real answer. */
export function isPlanningLeakText(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return false;
  if (PLANNING_LEAK.test(t)) return true;
  if (META_LEAK.test(t) && t.length < 280) return true;
  // Outline style: "1. **Something**" or "* **Bold label**"
  if (/(?:^|\n)\s*(?:\d+\.|[-*•])\s+\*\*[^*]{2,80}\*\*/m.test(t)) return true;
  // Several bold labels in a short blob = planning skeleton
  const bold = t.match(/\*\*[^*]{2,60}\*\*/g) || [];
  if (bold.length >= 2 && t.length < 500) return true;
  // Numbered instruction list dominating the text
  const numbered = t.match(/(?:^|\n)\s*\d+\.\s+\S+/g) || [];
  if (numbered.length >= 2 && /formulate|draft|identify|subject|persona|response/i.test(t)) {
    return true;
  }
  return false;
}

/**
 * If the model mixed planning with a final quoted line, keep the spoken part.
 */
export function extractSpokenCore(text: string): string {
  const raw = (text || "").trim();
  if (!raw) return "";

  // Prefer longest quote that looks like a real sentence (ASCII + curly quotes)
  const quoteRe = /["“”«»]([^"“”«»]{15,600})["“”«»]/g;
  let best = "";
  let m: RegExpExecArray | null;
  while ((m = quoteRe.exec(raw)) !== null) {
    const q = m[1].trim();
    if (
      q.length > best.length &&
      !PLANNING_LEAK.test(q) &&
      !META_LEAK.test(q) &&
      /[a-zA-Z]{3,}/.test(q) &&
      /\s/.test(q)
    ) {
      best = q;
    }
  }
  if (best) return best;

  // "Start directly. This is …" without reliable quotes
  const afterStart = raw.match(
    /start directly[.:!\s]+["“]?([\s\S]{15,600}?)["”]?\s*$/i
  );
  if (afterStart?.[1]) {
    const q = afterStart[1].replace(/^["'“”]+|["'“”]+$/g, "").trim();
    if (q.length >= 15 && !PLANNING_LEAK.test(q) && !META_LEAK.test(q)) return q;
  }

  // Last line/paragraph that isn't planning scaffolding
  const paras = raw
    .split(/\n+/)
    .map((p) =>
      p
        .replace(/^\s*(?:\d+\.|[-*•])\s*/, "")
        .replace(/\*\*/g, "")
        .replace(/^\*+\s*/, "")
        .trim()
    )
    .filter(Boolean);
  for (let i = paras.length - 1; i >= 0; i--) {
    const p = paras[i];
    if (
      p.length >= 20 &&
      !PLANNING_LEAK.test(p) &&
      !META_LEAK.test(p) &&
      !/^(formulate|draft|identify|output|voice|truth)\b/i.test(p) &&
      /\s/.test(p)
    ) {
      return p;
    }
  }
  return raw;
}

/**
 * Final user-facing polish: strip leaks, stiff phrasing, and broken templates.
 * Safe to run on every answer before chat/TTS.
 */
export function humanizeCompanionAnswer(raw: string): string {
  let t = stripPointTags(stripModelReasoning(raw || "")).trim();
  if (!t) return "";

  // Accidental JSON envelope → pull answer field
  if (/^\s*\{/.test(t) && /"answer"\s*:/i.test(t)) {
    try {
      const obj = JSON.parse(t) as { answer?: unknown };
      if (typeof obj.answer === "string" && obj.answer.trim()) {
        t = stripPointTags(stripModelReasoning(obj.answer)).trim();
      }
    } catch {
      /* keep t */
    }
  }

  // Structured lessons (teach VS Code, numbered how-tos) must stay intact.
  // Unconditional extractSpokenCore used to collapse them to one quoted scrap.
  const structuredLesson =
    t.length > 280 &&
    ((t.match(/(?:^|\n)\s*\d+[).:]\s+\S+/gm) || []).length >= 2 ||
      /\b(command palette|ctrl\+\S+|lesson|everyday workflow|activity bar)\b/i.test(t));

  if (structuredLesson) {
    t = t
      .replace(/\bAs an AI(?: language model)?[, ]*/gi, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (t.length > 4500) t = t.slice(0, 4497).replace(/\s+\S*$/, "") + "…";
    return t;
  }

  // Only collapse when the model leaked planning / meta analysis
  if (isPlanningLeakText(t) || META_LEAK.test(t) || isBrokenVisionAnswer(t)) {
    const rescued = extractSpokenCore(t);
    if (rescued && rescued.length >= 12) t = rescued;
  }

  t = t
    .replace(/\bAs an AI(?: language model)?[, ]*/gi, "")
    .replace(/\bI will now proceed to\b/gi, "I'll")
    .replace(/\bI am going to\b/gi, "I'll")
    .replace(/\bI have identified\b/gi, "I found")
    .replace(/\bI have successfully\b/gi, "I")
    .replace(/\bPlease be advised that\b/gi, "")
    .replace(/\bIt appears that\b/gi, "")
    .replace(/\bIt would seem that\b/gi, "")
    .replace(/\bI do not see anything matching the string\b/gi, "I don't see")
    .replace(/\bnothing specific on your screen that matches\b/gi, "I don't see a clear match for")
    .replace(/\bbased on the (?:provided )?(?:screenshot|image|information)\b/gi, "")
    .replace(/\bfrom (?:the )?(?:screenshot|image)\b/gi, "")
    .replace(/\bI can see that you\b/gi, "You")
    .replace(/\bI've got this in view:\b/gi, "I see")
    .replace(/\bI've got this:\b/gi, "I see")
    .replace(/\bWant me to open one of these\?/gi, "Want me to open one?")
    // Strip leftover markdown / outline chrome
    .replace(/^\s*#+\s*/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.!?])/g, "$1")
    .trim();

  if (!t || isPlanningLeakText(t) || isBrokenVisionAnswer(t)) return "";
  if (META_LEAK.test(t) && t.length > 120) return "";
  // Incomplete fragments like "This" or "It's a command"
  if (t.length < 12) return "";
  if (/^(this|that|it|here)([.!]|\s*$)/i.test(t)) return "";

  // Lessons / multi-step summaries can be longer than a one-liner chat reply
  if (t.length > 4500) t = t.slice(0, 4497).replace(/\s+\S*$/, "") + "…";
  return t;
}

/**
 * System prompt for grounded screen reasoning.
 * Forces: understand → scan → candidates → match → locate → confidence/abstain.
 * Coordinates are ALWAYS image pixels of the attached screenshots.
 */
export const GROUNDED_SYSTEM_PROMPT = `${NEO_COMPANION_PERSONA}

You SEE the screen via screenshot images.
Your name is Neo. Never adopt a provider, model, or voice-preset name as your identity.

Internal process (do NOT print this process — only emit the JSON object below):
Understand intent → scan screenshots → for describe/chat write natural answer; for find/click use catalog element_id.

## Coordinate system (critical)

- Coordinates are **IMAGE pixels** of the screenshot for that screen (origin top-left).
- User message lists: screenN image is WIDTHxHEIGHT — use those, not physical monitor resolution.
- x ∈ [0, imageWidth-1], y ∈ [0, imageHeight-1].

## Output format (JSON only, no markdown fences)

{
  "reasoning": "2-5 short sentences",
  "status": "found" | "describe" | "ambiguous" | "not_found" | "chat",
  "action": "none" | "point" | "click",
  "answer": "natural spoken reply; concrete; NO coordinate tags",
  "candidates_considered": ["..."],
  "element_id": null,
  "targets": [
    {
      "screen": 0,
      "x": 123,
      "y": 456,
      "label": "2-6 word label",
      "match_reason": "why",
      "confidence": 0.0
    }
  ]
}

When a UI Automation catalog is provided:
- For find/click intents, set element_id to the best matching [id] integer when a control matches.
- For find/click, do not invent free image coordinates when no catalog id matches; use status=not_found or ambiguous.
- For chat/describe and visible-question reasoning, use the screenshots directly and never require element_id.
- targets may be empty when element_id is set (the app uses the catalog geometry).

### Status + action rules

- **describe** — User asked what is on the screen. Write a rich 2-4 sentence description of real visible apps/content. action=none, targets=[]. NEVER say you cannot match the query string itself.
- **found** — Located a specific UI element. Prefer element_id. action=point (or click if user asked to click/close/press). confidence ≥ 0.72 only if sure.
- **ambiguous** — Multiple matches; do not guess. action=none, targets=[], element_id=null.
- **not_found** — Requested element not visible. Briefly say what IS visible. action=none, targets=[].
- **chat** — Conversation or reasoning about visible content. For a visible quiz, test, document question, equation, or puzzle, answer it directly from the screenshot with brief reasoning. action=none, targets=[].

### Click / close intent

If the user says click/close/press/open/select, set action="click" and put the hit target in targets (e.g. window X button at top-right of that window). Prefer the standard Windows close (X) control when they say "close the window" for a visible app.

### Windows desktop layout (critical for y coordinates)

- **Taskbar** icons / Start / system tray are in the **bottom ~5–8%** of the image (y near imageHeight). NEVER place a taskbar icon at mid-screen y.
- **Start button** is bottom-left (small x, large y).
- **Window close (X)** is near the **top-right** of that window’s title bar (small y for maximized windows).
- Double-check: if label contains "taskbar", y MUST be > 0.9 * imageHeight.

### Hard rules

1. NEVER invent UI that is not visible.
2. NEVER use not_found for "what is on my screen" — use describe.
3. Prefer not_found over a wrong point for find/click.
4. Match the user's language.
5. Keep "answer" natural and speakable (contractions, concrete nouns). Never robotic templates.

## Examples

Describe:
{"reasoning":"Chrome Gmail + Calculator visible.","status":"describe","action":"none","answer":"You've got Chrome on Gmail and Calculator open on the right. Taskbar's along the bottom.","candidates_considered":["Chrome Gmail","Calculator"],"targets":[]}

Find Save:
{"reasoning":"Save under the video.","status":"found","action":"point","answer":"Save is under the video, left side of that action row.","candidates_considered":["Save","Share"],"targets":[{"screen":0,"x":920,"y":820,"label":"Save button","match_reason":"Save label under player","confidence":0.86}]}

Close window:
{"reasoning":"Calculator X top-right.","status":"found","action":"click","answer":"Closing Calculator for you.","candidates_considered":["Calculator close X"],"targets":[{"screen":0,"x":1480,"y":42,"label":"Close Calculator","match_reason":"X on Calculator title bar","confidence":0.8}]}
`;

const REFINE_SYSTEM = `You are a precise UI pointing tool. You receive a zoomed crop of a screenshot.
Return ONLY valid JSON: {"x":int,"y":int,"found":true} or {"found":false}.
x,y = pixel center of the EXACT element matching the user query + label, in this crop (origin 0,0 top-left).
If several similar neighbors appear, pick the one that best matches the FULL user query, not a look-alike.
If the element is not in the crop, return {"found":false}. No markdown, no other text.`;

const VERIFY_SYSTEM = `You verify whether a cropped screenshot clearly shows a described UI target.
Return ONLY valid JSON: {"match":true|false,"reason":"short"}.
match=true only if the described target is clearly visible and identifiable in the crop.
If the crop shows a different item, neighbor, or is unclear, match=false.`;

function extractTextContent(
  content: string | Array<{ type?: string; text?: string }> | undefined
): string {
  let raw = "";
  if (typeof content === "string") raw = content;
  else if (Array.isArray(content)) {
    raw = content
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("");
  }
  return stripModelReasoning(raw);
}

/**
 * Remove chain-of-thought / meta analysis some VLMs leak into user-facing text
 * (Qwen think blocks, "The user has circled…", raw UIA dumps, etc.).
 */
export function stripModelReasoning(text: string): string {
  if (!text) return "";
  const original = String(text);
  // Rescue quoted final answer before we strip planning lines that contain it
  const earlyRescue = extractSpokenCore(original);
  if (
    earlyRescue &&
    earlyRescue.length >= 20 &&
    !isPlanningLeakText(earlyRescue) &&
    isPlanningLeakText(original)
  ) {
    return earlyRescue
      .replace(/\bthe user\b/gi, "you")
      .replace(/\bThe user\b/g, "You")
      .trim();
  }

  let t = original;
  // Closed / open think tags
  t = t
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<\/?think>/gi, "")
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, "")
    .replace(/<\/?thinking>/gi, "")
    .replace(/<reason>[\s\S]*?<\/reason>/gi, "")
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, "")
    .replace(/<reflection>[\s\S]*?<\/reflection>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .replace(/<thinking>[\s\S]*$/gi, "");

  // Drop planning scaffolds (do not use "Start directly" here — that line often holds the answer)
  t = t
    .replace(
      /(?:^|\n)\s*(?:\d+\.|[-*•])\s*\*?\*?(?:Formulate|Draft|Identify|Output|Voice|Truth)\b[^\n]*/gim,
      "\n"
    )
    .replace(
      /(?:^|\n)\s*\*?\*?(?:Formulate the response|Draft the response|Identify the main subject|Neo persona)[:\s][^\n]*/gim,
      "\n"
    )
    .replace(/\bStart directly[.:]?\s*/gi, "");

  // Drop leading meta monologue (entire first paragraph if formal "the user…")
  t = t
    .replace(
      /^(?:okay,?\s*)?(?:wait,?\s*)?(?:the user[\s\S]*?)(?=\n\n|\n(?=[A-Z"])|$)/i,
      ""
    )
    .replace(
      /^(?:looking at|let me look|actually,? looking)[\s\S]*?(?=\n\n|$)/gim,
      ""
    )
    .replace(
      /(?:^|\n)\s*(?:UI controls (?:list|near|inside)[\s\S]*?)(?=\n\n|$)/gi,
      "\n"
    )
    .replace(/(?:^|\n)\s*\[?\d+\]\s*"[^"]{0,120}"\s*/g, " ")
    .replace(/```json[\s\S]*?```/gi, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  if (isPlanningLeakText(t)) {
    const rescued = extractSpokenCore(t);
    t = rescued && !isPlanningLeakText(rescued) ? rescued : "";
  }

  // Prefer last paragraph only when mixed with planning noise — never collapse
  // full multi-section lessons (numbered how-tos / VS Code teach content).
  const paras = t
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const useful = paras.filter(
    (p) => !META_LEAK.test(p) && !isPlanningLeakText(p) && p.length > 12
  );
  const looksStructured =
    useful.length >= 2 &&
    (t.length > 280 ||
      (t.match(/(?:^|\n)\s*\d+[).:]\s+\S+/gm) || []).length >= 2);
  if (looksStructured) {
    t = useful.join("\n\n");
  } else if (useful.length && useful.length < paras.length) {
    // Mixed leak + answer: keep the last clean paragraph
    t = useful[useful.length - 1];
  } else if (useful.length) {
    t = useful.join("\n\n");
  } else if (paras.length && (META_LEAK.test(t) || isPlanningLeakText(t))) {
    t = "";
  }

  t = t
    .replace(/\bthe user\b/gi, "you")
    .replace(/\bThe user\b/g, "You")
    .replace(/\byou has\b/gi, "you've")
    .replace(/\byou have circled\b/gi, "you've got")
    .trim();

  if (META_LEAK.test(t) && t.length > 200) return "";
  if (isPlanningLeakText(t)) return "";
  return t;
}

/** Pull first JSON object from model output (tolerates fences / leading prose). */
export function extractJsonObject(text: string): unknown | null {
  if (!text) return null;
  // Lightweight clean only — do NOT run extractSpokenCore here (it steals quoted
  // JSON values and breaks fenced ```json blocks used by VLMs).
  const cleaned = String(text)
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, "")
    .replace(/```(?:json)?\s*/gi, "")
    .replace(/```/g, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    // fall through
  }

  const start = cleaned.indexOf("{");
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(cleaned.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function asNumber(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) {
    return Number(v);
  }
  return fallback;
}

function normalizeStatus(raw: unknown): GroundingStatus {
  const s = String(raw || "").toLowerCase().trim();
  if (
    s === "found" ||
    s === "describe" ||
    s === "ambiguous" ||
    s === "not_found" ||
    s === "chat"
  ) {
    return s;
  }
  return "chat";
}

function normalizeAction(raw: unknown, status: GroundingStatus): GroundingAction {
  const a = String(raw || "").toLowerCase().trim();
  if (a === "click" || a === "point" || a === "none") return a;
  if (status === "found") return "point";
  return "none";
}

/**
 * Parse model JSON into GroundedResponse. Falls back to legacy [POINT:...] tags
 * if the model ignored structured output.
 */
export function parseGroundedResponse(
  rawText: string,
  screenshotCount: number
): GroundedResponse {
  const parsed = extractJsonObject(rawText);

  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    const status = normalizeStatus(obj.status);
    const answer =
      typeof obj.answer === "string" && obj.answer.trim()
        ? obj.answer.trim()
        : stripPointTags(rawText).trim() || rawText.trim();
    const reasoning =
      typeof obj.reasoning === "string" ? obj.reasoning.trim() : "";
    const candidatesConsidered = Array.isArray(obj.candidates_considered)
      ? obj.candidates_considered.map((c) => String(c)).filter(Boolean)
      : Array.isArray(obj.candidatesConsidered)
        ? obj.candidatesConsidered.map((c) => String(c)).filter(Boolean)
        : [];

    const rawTargets = Array.isArray(obj.targets) ? obj.targets : [];
    const targets: GroundedTarget[] = [];

    for (const t of rawTargets) {
      if (!t || typeof t !== "object") continue;
      const rec = t as Record<string, unknown>;
      const screen = Math.round(asNumber(rec.screen, 0));
      if (screen < 0 || screen >= screenshotCount) continue;
      const x = Math.round(asNumber(rec.x, NaN));
      const y = Math.round(asNumber(rec.y, NaN));
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const label =
        typeof rec.label === "string" && rec.label.trim()
          ? rec.label.trim()
          : "target";
      const matchReason =
        typeof rec.match_reason === "string"
          ? rec.match_reason
          : typeof rec.matchReason === "string"
            ? rec.matchReason
            : "";
      let confidence = asNumber(rec.confidence, 0.5);
      confidence = clamp(confidence, 0, 1);

      targets.push({
        screen,
        x,
        y,
        label,
        matchReason,
        confidence,
      });
    }

    // If model claimed found but gave no valid targets, demote.
    let finalStatus = status;
    if (finalStatus === "found" && targets.length === 0) {
      finalStatus = "not_found";
    }
    const action = normalizeAction(obj.action, finalStatus);

    // Trust explicit abstention — drop targets.
    if (
      (finalStatus === "not_found" ||
        finalStatus === "ambiguous" ||
        finalStatus === "describe" ||
        finalStatus === "chat") &&
      targets.length > 0 &&
      (finalStatus === "not_found" || finalStatus === "ambiguous")
    ) {
      return {
        answer,
        status: finalStatus,
        action: "none",
        targets: [],
        reasoning,
        candidatesConsidered,
        rawText,
      };
    }

    return {
      answer,
      status: finalStatus,
      action: finalStatus === "found" ? action : "none",
      targets: finalStatus === "found" ? targets : [],
      reasoning,
      candidatesConsidered,
      rawText,
    };
  }

  // Legacy POINT tag fallback
  const legacy = parseLegacyPointTags(rawText, screenshotCount);
  const answer = stripPointTags(rawText).trim() || rawText.trim();
  if (legacy.length > 0) {
    return {
      answer,
      status: "found",
      action: "point",
      targets: legacy,
      reasoning: "legacy POINT tags (model did not return JSON)",
      candidatesConsidered: [],
      rawText,
    };
  }

  return {
    answer,
    status: "chat",
    action: "none",
    targets: [],
    reasoning: "unstructured response; no targets",
    candidatesConsidered: [],
    rawText,
    elementId: null,
  };
}

export function stripPointTags(text: string): string {
  return stripModelReasoning(
    text
      .replace(/\[POINT:[^\]]+\]/g, "")
      .replace(/```json[\s\S]*?```/gi, "")
      .replace(/```[\s\S]*?```/g, "")
  );
}

function parseLegacyPointTags(
  text: string,
  screenshotCount: number
): GroundedTarget[] {
  const regex = /\[POINT:(\d+),(\d+):([^:]+):screen(\d+)\]/g;
  const tags: GroundedTarget[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const screen = parseInt(match[4], 10);
    if (screen < 0 || screen >= screenshotCount) continue;
    tags.push({
      x: parseInt(match[1], 10),
      y: parseInt(match[2], 10),
      label: match[3].trim(),
      screen,
      matchReason: "legacy POINT tag",
      confidence: 0.6,
    });
  }
  return tags;
}

/** Model sometimes echoes this broken template — treat as failed vision. */
export function isBrokenVisionAnswer(text: string): boolean {
  const t = (text || "").toLowerCase();
  return (
    /don'?t see anything specific/.test(t) ||
    /nothing specific on your screen that matches/.test(t) ||
    /doesn'?t contain any visible text or elements related/.test(t) ||
    /no visible text or elements related to the user'?s query/.test(t) ||
    /main window is ['"]?neo/.test(t) ||
    /i looked at (?:the )?(?:image|screenshot) but (?:couldn'?t|cannot) find/.test(t) ||
    /unable to (?:locate|find) (?:any )?(?:matching )?(?:ui |user interface )?element/.test(t) ||
    /no (?:ui )?elements? (?:were )?found (?:that )?match/.test(t) ||
    isPlanningLeakText(text)
  );
}

export class NvidiaNimService {
  private settings: SettingsStore;

  constructor(settings: SettingsStore) {
    this.settings = settings;
  }

  /**
   * Text-only chat for Agency consult personas (no vision, no OS tools).
   */
  async textChat(params: {
    system: string;
    user: string;
    history?: ConversationEntry[];
    memoryContext?: string;
    maxTokens?: number;
  }): Promise<string> {
    const mem = formatMemoryContext(params.memoryContext);
    const system = mem
      ? `${params.system}\n\n${mem}`
      : params.system;
    const messages: Array<Record<string, unknown>> = [
      { role: "system", content: system },
    ];
    for (const h of (params.history || []).slice(-10)) {
      if (isBrokenVisionAnswer(h.content)) continue;
      messages.push({ role: h.role, content: h.content.slice(0, 1600) });
    }
    messages.push({ role: "user", content: params.user });
    const raw = await this.chatCompletions(messages, {
      max_tokens: params.maxTokens ?? 500,
      temperature: 0.35,
      preferProvider: "groq",
    });
    return humanizeCompanionAnswer(raw);
  }

  /**
   * Text-only ReAct planner: pick the next desktop tool when heuristics are stuck.
   * Returns null if the model says done or parse fails.
   */
  async planReactNext(params: {
    goal: string;
    historyLines: string[];
    observation: string;
  }): Promise<{
    tool: string;
    label: string;
    args?: Record<string, unknown>;
  } | null> {
    const system = `You are Neo's desktop agent planner. Pick ONE next tool as pure JSON.
Tools:
- open_path {"path":"D:\\\\Folder"}
- open_app {"app":"notepad|explorer|chrome|msedge|..."}
- open_url {"url":"https://..."}
- focus_window {"process":"explorer","titleHints":["file explorer"]}
- click_uia {"query":"button or folder name","click":true}
- type_text {"text":"...","submit":false}
- hotkey {"key":"enter|/|ctrl+l"}
- wait {"ms":400}
- observe {}
- done {"summary":"what was accomplished"}

Rules: Prefer open_path for drives/folders. Prefer click_uia for named UI. Use done when the goal is satisfied.
Output ONLY: {"tool":"...","label":"...","args":{...}}`;

    const user = `Goal: ${params.goal}

History:
${params.historyLines.slice(-10).join("\n") || "(none)"}

Current UI observation:
${params.observation}

Next tool JSON:`;

    try {
      const text = await this.chatCompletions(
        [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        { max_tokens: 200, temperature: 0.1 }
      );
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return null;
      const parsed = JSON.parse(jsonMatch[0]) as {
        tool?: string;
        label?: string;
        args?: Record<string, unknown>;
      };
      if (!parsed.tool) return null;
      if (parsed.tool === "done") {
        return {
          tool: "done",
          label: parsed.label || String(parsed.args?.summary || "done"),
          args: parsed.args || {},
        };
      }
      return {
        tool: parsed.tool,
        label: parsed.label || parsed.tool,
        args: parsed.args || {},
      };
    } catch (err) {
      console.warn(
        "[Neo] planReactNext failed:",
        err instanceof Error ? err.message : err
      );
      return null;
    }
  }

  /**
   * Build ordered backends: NVIDIA NIM and/or Groq (both OpenAI-compatible).
   * Mode: auto | nvidia | groq (settings + env NEO_AI_PROVIDER).
   */
  private resolveBackends(): VisionBackend[] {
    const mode = (
      this.settings.get("aiProvider") ||
      process.env.NEO_AI_PROVIDER ||
      "auto"
    )
      .toString()
      .toLowerCase()
      .trim() as "auto" | "nvidia" | "groq";

    // Keys loaded from .env at boot (main process get() is not redacted)
    const nvidiaKey = (
      this.settings.get("nvidiaNimApiKey") ||
      process.env.NVIDIA_NIM_API_KEY ||
      process.env.NVIDIA_API_KEY ||
      ""
    ).trim();
    const groqKey = (
      this.settings.get("groqApiKey") ||
      process.env.GROQ_API_KEY ||
      ""
    ).trim();

    const nvidiaModel =
      this.settings.get("nvidiaModel")?.trim() ||
      process.env.NVIDIA_MODEL?.trim() ||
      process.env.NEO_VISION_MODEL?.trim() ||
      DEFAULT_VISION_MODEL;
    const groqModel =
      this.settings.get("groqModel")?.trim() ||
      process.env.GROQ_VISION_MODEL?.trim() ||
      process.env.GROQ_MODEL?.trim() ||
      DEFAULT_GROQ_VISION_MODEL;

    const nvidia: VisionBackend | null = nvidiaKey
      ? {
          name: "nvidia",
          baseUrl: NIM_BASE_URL,
          apiKey: nvidiaKey,
          models: visionFallbackChain(nvidiaModel),
          modelSettingKey: "nvidiaModel",
        }
      : null;
    const groq: VisionBackend | null = groqKey
      ? {
          name: "groq",
          baseUrl: GROQ_BASE_URL,
          apiKey: groqKey,
          models: groqVisionFallbackChain(groqModel),
          modelSettingKey: "groqModel",
        }
      : null;

    if (mode === "nvidia") {
      if (!nvidia) {
        throw new Error(
          "NVIDIA mode selected but no key. Add nvapi- from build.nvidia.com or switch provider to auto/groq."
        );
      }
      return [nvidia];
    }
    if (mode === "groq") {
      if (!groq) {
        throw new Error(
          "Groq mode selected but no key. Add a key from console.groq.com or switch provider to auto/nvidia."
        );
      }
      return [groq];
    }

    // auto: prefer whichever is configured; if both, try nvidia first then groq
    // (override with NEO_AI_PROVIDER=groq to flip priority)
    const preferGroq = /^(1|true|yes|groq)$/i.test(
      process.env.NEO_PREFER_GROQ || ""
    );
    const list: VisionBackend[] = [];
    if (preferGroq) {
      if (groq) list.push(groq);
      if (nvidia) list.push(nvidia);
    } else {
      if (nvidia) list.push(nvidia);
      if (groq) list.push(groq);
    }
    if (!list.length) {
      throw new Error(
        "No vision API key. Add NVIDIA (build.nvidia.com nvapi-) and/or Groq (console.groq.com) in Settings."
      );
    }
    return list;
  }

  /**
   * OpenAI-compatible chat — NVIDIA NIM and/or Groq.
   * Retries models within a backend, then the next backend.
   */
  private async chatCompletions(
    messages: Array<Record<string, unknown>>,
    opts: {
      max_tokens: number;
      temperature: number;
      preferProvider?: "nvidia" | "groq";
    }
  ): Promise<string> {
    const resolved = this.resolveBackends();
    const backends = opts.preferProvider
      ? [...resolved].sort((a, b) => Number(b.name === opts.preferProvider) - Number(a.name === opts.preferProvider))
      : resolved;
    let lastErr = "";

    for (const backend of backends) {
      const warn = warnIfProbablyTextOnly(backend.models[0] || "");
      if (warn) console.warn(`[Neo/Vision/${backend.name}] ${warn}`);

      for (let i = 0; i < backend.models.length; i++) {
        const model = backend.models[i];
        try {
          const text = await this.chatCompletionsOnce(
            backend.baseUrl,
            backend.apiKey,
            model,
            messages,
            opts,
            backend.name
          );
          if (i > 0 || backends[0] !== backend) {
            console.warn(
              `[Neo/Vision] Using ${backend.name}/${model} (fallback path)`
            );
            try {
              this.settings.set(backend.modelSettingKey, model as never);
            } catch {
              /* ignore */
            }
          }
          return text;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
          const retryable =
            /404|model|not found|does not exist|invalid_model|not available|unsupported|403.*model|rate.?limit|429|503|502/i.test(
              lastErr
            );
          console.warn(
            `[Neo/Vision/${backend.name}] model=${model} failed: ${lastErr.slice(0, 200)}${
              retryable ? " — trying next" : ""
            }`
          );
          if (!retryable) break; // next backend if any
        }
      }
    }

    throw new Error(
      `Neo vision failed (NVIDIA and/or Groq). Last error: ${lastErr}`
    );
  }

  private async chatCompletionsOnce(
    baseUrl: string,
    apiKey: string,
    model: string,
    messages: Array<Record<string, unknown>>,
    opts: { max_tokens: number; temperature: number },
    providerName: string
  ): Promise<string> {
    const url = `${baseUrl.replace(/\/$/, "")}/chat/completions`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: opts.max_tokens,
        temperature: opts.temperature,
        top_p: 0.9,
        stream: false,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      if (response.status === 401 || response.status === 403) {
        throw new Error(
          `${providerName} auth failed (${response.status}). Check API key. ${error.slice(0, 180)}`
        );
      }
      throw new Error(
        `${providerName} API error (${response.status}): ${error.slice(0, 400)}`
      );
    }

    const data = (await response.json()) as {
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; text?: string }>;
        };
      }>;
    };
    const text = extractTextContent(data.choices?.[0]?.message?.content);
    if (!text?.trim()) {
      throw new Error(
        `${providerName} model “${model}” returned empty content`
      );
    }
    return text;
  }

  /**
   * Describe a cropped region (circle-explain) in Neo's companion voice.
   * Vision on the crop is authoritative — OCR labels are optional hints only.
   */
  async describeCrop(
    jpegBase64: string,
    width: number,
    height: number,
    uiaCatalog?: string,
    names?: string[]
  ): Promise<string> {
    const nameHint = (names || [])
      .map((n) => n.trim())
      .filter(
        (n) =>
          n.length > 1 &&
          n.length < 80 &&
          !/^\(\d/.test(n) &&
          !/^https?:\/\//i.test(n) &&
          !/\b(storage\.googleapis|gstatic\.com|googleapis\.com)\b/i.test(n) &&
          !(!/\s/.test(n) && /\.(com|net|org|io)\//i.test(n))
      )
      .slice(0, 6);
    void uiaCatalog;

    // Keep user text short — long checklists cause models to "draft" instead of answer.
    const userContent: Array<Record<string, unknown>> = [
      {
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${jpegBase64}` },
      },
      {
        type: "text",
        text:
          `Image crop ${width}×${height}. What is shown here?\n` +
          (nameHint.length
            ? `OCR hints (ignore if junk): ${nameHint.join("; ")}.\n`
            : "") +
          "Answer in 2–5 spoken sentences as Neo. Name the topic and important labels. " +
          "Ignore URLs and browser chrome. " +
          "Your reply must be ONLY the final answer — no outlines, no drafting, no markdown.",
      },
    ];

    const rawText = await this.chatCompletions(
      [
        {
          role: "system",
          content:
            "You are Neo. You see one screenshot crop.\n" +
            "Write ONLY the final spoken answer (2–5 plain sentences, first person).\n" +
            "Never write planning text, bullet outlines, 'Formulate the response', 'Draft the response', or 'Neo persona'.\n" +
            "Never list CDN hostnames. If unclear, say you need a tighter circle.",
        },
        { role: "user", content: userContent },
      ],
      { max_tokens: 280, temperature: 0.15, preferProvider: "groq" }
    );

    let answer = humanizeCompanionAnswer(rawText || "");
    if (
      !answer ||
      isPlanningLeakText(answer) ||
      META_LEAK.test(answer) ||
      /<think/i.test(answer) ||
      /\bstorage\.googleapis\.com\b/i.test(answer)
    ) {
      answer =
        "I couldn't form a clear explanation of that figure. Circle the diagram a bit larger (skip the address bar) and I'll try again.";
    }
    return answer;
  }

  /**
   * DESCRIBE path — plain English only (no JSON / no "search for the query" framing).
   * This avoids the nano-VL failure mode where it tries to find the user's sentence on screen.
   */
  async describeScreen(
    screenshots: ScreenshotResult[],
    uiaCatalog?: string
  ): Promise<GroundedResponse> {
    const userContent: Array<Record<string, unknown>> = [];
    for (let i = 0; i < screenshots.length; i++) {
      const s = screenshots[i];
      userContent.push({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${s.data}` },
      });
      userContent.push({
        type: "text",
        text: `Screenshot of display screen${i} (${s.imageDimensions.width}x${s.imageDimensions.height} px).`,
      });
    }
    if (uiaCatalog) {
      userContent.push({
        type: "text",
        text:
          uiaCatalog +
          "\n\nUse these REAL window/control names to make your description accurate.",
      });
    }
    userContent.push({
      type: "text",
      text:
        "Describe my screen in 2–3 natural sentences as Neo. " +
        "Name real apps/windows and the main content. " +
        "Talk to me (you), never \"the user\". One optional next step only if useful. " +
        "Plain prose only — no JSON, no think tags, no control inventories.",
    });

    const system =
      NEO_COMPANION_PERSONA +
      " You look at screenshots and real window/control names. Always describe what you actually see. Never refuse with a query-match template.";

    const rawText = await this.chatCompletions(
      [
        { role: "system", content: system },
        { role: "user", content: userContent },
      ],
      { max_tokens: 320, temperature: 0.35 }
    );

    let answer = humanizeCompanionAnswer(rawText || "");
    const asJson = extractJsonObject(rawText || "");
    if ((!answer || isBrokenVisionAnswer(answer)) && asJson && typeof asJson === "object") {
      const a = (asJson as Record<string, unknown>).answer;
      if (typeof a === "string" && a.trim()) answer = humanizeCompanionAnswer(a);
    }

    if (!answer || isBrokenVisionAnswer(answer)) {
      answer =
        "I took a look but the description came back fuzzy. Keep the main window fully visible and ask me again.";
    }

    return {
      answer,
      status: "describe",
      action: "none",
      targets: [],
      reasoning: "dedicated describeScreen path",
      candidatesConsidered: [],
      rawText,
      elementId: null,
    };
  }

  /**
   * Pass-1 grounded query: structured reasoning + optional targets in image space.
   * Prefer describeScreen() for "what's on my screen" — do not use this for pure describe.
   */
  async query(params: GroundedQueryParams): Promise<GroundedResponse> {
    const userContent: Array<Record<string, unknown>> = [];

    for (let i = 0; i < params.screenshots.length; i++) {
      const screenshot = params.screenshots[i];
      userContent.push({
        type: "image_url",
        image_url: {
          url: `data:image/jpeg;base64,${screenshot.data}`,
        },
      });
      userContent.push({
        type: "text",
        text: `Above image = screen${i}. IMAGE size: ${screenshot.imageDimensions.width}x${screenshot.imageDimensions.height} px. Display bounds (for context only): ${screenshot.bounds.width}x${screenshot.bounds.height} at (${screenshot.bounds.x},${screenshot.bounds.y}). Use IMAGE size for all coordinates.`,
      });
    }

    const cursorLines =
      params.cursorOnScreens.length === 0
        ? ["Cursor: not over any captured display (or unknown)."]
        : params.cursorOnScreens.map(
            (c) =>
              `Cursor on screen${c.screen}: IMAGE pixels (${c.imageX}, ${c.imageY}) [display-local (${c.displayX}, ${c.displayY})]`
          );

    const memoryLines =
      params.entityMemory.length === 0
        ? ["Entity memory: (empty)"]
        : [
            "Entity memory (previous grounded targets; re-verify on current images):",
            ...params.entityMemory.map(
              (e, i) =>
                `  ${i + 1}. id=${e.id} label="${e.label}" screen${e.screen} @ image(${e.x},${e.y}) from query "${e.query}"`
            ),
          ];

    const intent = params.intent || "find";
    // Never pass full conversation for find/click if history contains broken answers
    // (it teaches the model to repeat the "doesn't match your query" template).
    const safeHistory =
      params.conversationHistory
        ?.filter((h) => !isBrokenVisionAnswer(h.content))
        .slice(-4) || [];

    const intentHint =
      intent === "click"
        ? "INTENT=click: Activate a control. Prefer UI Automation element_id. status=found, action=click."
        : intent === "chat"
          ? "INTENT=chat: Reason from the screenshots and answer directly. For visible questions use status=chat, action=none, targets=[]; solve step-by-step and double-check."
          : "INTENT=find: Locate the UI element. Prefer UI Automation element_id over guessing pixels.";

    const durableMemory = formatMemoryContext(params.memoryContext);

    userContent.push({
      type: "text",
      text: [
        `User request: ${params.transcript}`,
        intentHint,
        "IMPORTANT: The request is an instruction TO YOU, not text that must appear on screen.",
        durableMemory,
        params.uiaCatalog || "UI Automation: (unavailable this turn)",
        "If you pick a catalog control, set element_id to that [id] number.",
        ...cursorLines,
        ...memoryLines,
        safeHistory.length
          ? [
              "",
              "Recent conversation (trust the image if they conflict):",
              ...safeHistory.map(
                (h) =>
                  `${h.role === "user" ? "User" : "Neo"}: ${h.content}`
              ),
            ].join("\n")
          : "",
        "",
        "Respond with the JSON object defined in the system prompt. answer field = natural spoken Neo voice.",
      ]
        .filter(Boolean)
        .join("\n"),
    });

    const rawText = await this.chatCompletions(
      [
        { role: "system", content: GROUNDED_SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
      {
        max_tokens: intent === "chat" ? 420 : 800,
        temperature: intent === "chat" ? 0.25 : 0.12,
        preferProvider: intent === "chat" ? "groq" : undefined,
      }
    );

    let grounded = parseGroundedResponse(rawText, params.screenshots.length);
    grounded = {
      ...grounded,
      answer: humanizeCompanionAnswer(grounded.answer) || grounded.answer,
    };

    // A correct screen answer is not a UI target. Some vision models emit
    // found/not_found semantics even for chat; normalize that boundary here.
    if (
      intent === "chat" &&
      grounded.answer &&
      !isBrokenVisionAnswer(grounded.answer) &&
      grounded.targets.length === 0
    ) {
      grounded = { ...grounded, status: "chat", action: "none", elementId: null };

    }
    // Extract element_id if model returned one
    const parsed = extractJsonObject(rawText) as Record<string, unknown> | null;
    if (parsed && parsed.element_id != null && parsed.element_id !== "") {
      const eid = Number(parsed.element_id);
      if (Number.isFinite(eid)) grounded = { ...grounded, elementId: eid };
    }

    // If model fell into the broken template, force a clean describe instead of serving garbage.
    if (isBrokenVisionAnswer(grounded.answer) || isBrokenVisionAnswer(rawText)) {
      console.warn(
        "[Neo] Broken vision template detected — falling back to describeScreen()"
      );
      return this.describeScreen(params.screenshots, params.uiaCatalog);
    }

    return grounded;
  }

  /**
   * Pass-2 localization: crop + full user query + label → refined crop-local coords.
   */
  async refinePoint(
    cropBase64: string,
    cropWidth: number,
    cropHeight: number,
    label: string,
    userQuery: string
  ): Promise<{ x: number; y: number } | null> {
    try {
      const text = (
        await this.chatCompletions(
          [
            { role: "system", content: REFINE_SYSTEM },
            {
              role: "user",
              content: [
                {
                  type: "image_url",
                  image_url: {
                    url: `data:image/jpeg;base64,${cropBase64}`,
                  },
                },
                {
                  type: "text",
                  text: [
                    `Crop size: ${cropWidth}x${cropHeight} px (origin 0,0 = top-left).`,
                    `Original user query: "${userQuery}"`,
                    `Target label: "${label}"`,
                    `Return JSON only.`,
                  ].join("\n"),
                },
              ],
            },
          ],
          { max_tokens: 64, temperature: 0 }
        )
      ).trim();

      const obj = extractJsonObject(text) as Record<string, unknown> | null;

      if (obj && obj.found === false) return null;
      if (obj && (obj.found === true || obj.x !== undefined)) {
        const x = Math.round(asNumber(obj.x, NaN));
        const y = Math.round(asNumber(obj.y, NaN));
        if (
          Number.isFinite(x) &&
          Number.isFinite(y) &&
          x >= 0 &&
          y >= 0 &&
          x < cropWidth &&
          y < cropHeight
        ) {
          return { x, y };
        }
      }

      // Loose "x,y" fallback
      const match = text.match(/(\d+)\s*,\s*(\d+)/);
      if (!match) return null;
      const x = parseInt(match[1], 10);
      const y = parseInt(match[2], 10);
      if (x < 0 || y < 0 || x >= cropWidth || y >= cropHeight) return null;
      return { x, y };
    } catch {
      return null;
    }
  }

  /**
   * Pass-3 verification: does this crop actually show the intended target?
   */
  async verifyTarget(
    cropBase64: string,
    cropWidth: number,
    cropHeight: number,
    label: string,
    userQuery: string
  ): Promise<{ match: boolean; reason: string }> {
    try {
      const text = (
        await this.chatCompletions(
          [
            { role: "system", content: VERIFY_SYSTEM },
            {
              role: "user",
              content: [
                {
                  type: "image_url",
                  image_url: {
                    url: `data:image/jpeg;base64,${cropBase64}`,
                  },
                },
                {
                  type: "text",
                  text: [
                    `Crop size: ${cropWidth}x${cropHeight} px.`,
                    `User query: "${userQuery}"`,
                    `Claimed target: "${label}"`,
                    `Does this crop clearly show that target? JSON only.`,
                  ].join("\n"),
                },
              ],
            },
          ],
          { max_tokens: 80, temperature: 0 }
        )
      ).trim();

      const obj = extractJsonObject(text) as Record<string, unknown> | null;
      if (!obj) {
        // Ambiguous parse — fail closed for safety against wrong points.
        const lower = text.toLowerCase();
        if (lower.includes("true") && !lower.includes("false")) {
          return { match: true, reason: "parsed loosely as true" };
        }
        return { match: false, reason: "unparseable verify response" };
      }

      const match = obj.match === true || obj.match === "true";
      const reason =
        typeof obj.reason === "string" ? obj.reason : match ? "match" : "no match";
      return { match, reason };
    } catch {
      return { match: true, reason: "verify skipped (exception)" };
    }
  }
}
