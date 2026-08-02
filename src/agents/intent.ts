/**
 * Free, instant intent router (no LLM).
 * CrewAI-style "manager" step: decide which specialist path to run.
 */

import { isMultiStepCommand, isScreenReasoningRequest } from "./planner";
import { isTeachRequest } from "./teach";

export type AgentIntent =
  | "describe" // what's on my screen
  | "find" // where is X / show me
  | "click" // click / close / press
  | "task" // multi-step workflow (open → navigate → type → play)
  | "chat"; // general (includes teach/learn lessons)

export interface IntentResult {
  intent: AgentIntent;
  /** True if user wants a real mouse click, not just a point. */
  wantsClick: boolean;
  /** Short reason for logs. */
  reason: string;
}

const DESCRIBE =
  /\b(what('?s| is| are)?\s+(on|showing|visible)|what\s+do\s+you\s+see|describe\s+(my\s+)?screen|what('?s| is)\s+showing|screen\s+show|look\s+at\s+my\s+screen|what\s+am\s+i\s+looking\s+at)\b/i;

const CLICK =
  /\b(click|close|press|tap|hit|select|submit|dismiss|minimize|maximize|double[- ]?click|right[- ]?click|drag)\b/i;

// "how do i use X" is teach, not spatial find — keep how-do-i out of FIND
const FIND =
  /\b(where|show\s+me|find|point|locate|highlight|which|go\s+to|take\s+me\s+to)\b/i;

const TASK_VERB =
  /\b(open|launch|start|search|play|type|navigate|browse)\b/i;

/**
 * Classify user utterance with human heuristics (fast path).
 */
export function classifyIntent(transcript: string): IntentResult {
  const t = (transcript || "").trim();
  if (!t) {
    return { intent: "chat", wantsClick: false, reason: "empty" };
  }

  // Teach/learn before find ("how do I use VS Code" is not a UIA locate)
  if (isTeachRequest(t)) {
    return {
      intent: "chat",
      wantsClick: false,
      reason: "teach/learn lesson",
    };
  }

  if (DESCRIBE.test(t) && !CLICK.test(t) && !FIND.test(t) && !TASK_VERB.test(t)) {
    return {
      intent: "describe",
      wantsClick: false,
      reason: "describe-screen pattern",

    };
  }
  if (isScreenReasoningRequest(t)) {
    return {
      intent: "chat",
      wantsClick: false,
      reason: "reason about visible question",
    };
  }

  // Multi-step desktop workflows — but not "open X and teach me" (teach owns that)
  if (isMultiStepCommand(t) && !/\b(teach|learn|tutorial)\b/i.test(t)) {
    return {
      intent: "task",
      wantsClick: true,
      reason: "multi-step / open-search-play workflow",
    };
  }

  // "close the window" / "click save" → click path
  if (CLICK.test(t)) {
    return {
      intent: "click",
      wantsClick: true,
      reason: "action verb (click/close/press)",
    };
  }

  // Single open / play / search — skip when the real goal is a lesson
  if (/\b(open|launch|start|play)\b/i.test(t) && !isTeachRequest(t)) {
    return {
      intent: "task",
      wantsClick: true,
      reason: "open/play action (executor path)",
    };
  }

  if (FIND.test(t) || DESCRIBE.test(t)) {
    if (DESCRIBE.test(t) && !FIND.test(t)) {
      return {
        intent: "describe",
        wantsClick: false,
        reason: "describe-screen",
      };
    }
    // "show me how …" is teach; "show me the Save button" is find
    if (/\bshow\s+me\s+how\b/i.test(t)) {
      return { intent: "chat", wantsClick: false, reason: "teach/show-me-how" };
    }
    return {
      intent: "find",
      wantsClick: false,
      reason: "spatial / find pattern",
    };
  }

  if (/\b(button|menu|tab|icon|window|dialog|toolbar|sidebar)\b/i.test(t)) {
    return {
      intent: "find",
      wantsClick: false,
      reason: "UI noun without explicit verb",
    };
  }

  return { intent: "chat", wantsClick: false, reason: "general chat" };
}
