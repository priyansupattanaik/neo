/**
 * Neo multi-agent crew — roles, contracts, and pipeline stages.
 *
 * This is the architectural source of truth for how work is split.
 * Implementation lives in companion.ts (orchestrator) + specialists.
 *
 * ┌─────────────┐    ┌──────────────┐    ┌─────────────┐    ┌────────────┐
 * │ IntentAgent │ →  │ PerceiveAgent│ →  │  ActAgent   │ →  │ SpeakAgent │
 * │  (router)   │    │  (vision)    │    │ (cursor/UI) │    │   (TTS)    │
 * └─────────────┘    └──────────────┘    └─────────────┘    └────────────┘
 *
 * Multi-step / task intents use ReAct (src/agents/react.ts):
 *   Plan tools → executeTool → observe (UIA) → verify → recover → (LLM replan)
 */

import { AgentIntent, classifyIntent, IntentResult } from "./intent";
import { currentTraceId } from "../main/trace";

export type CrewStage =
  | "intent"
  | "capture"
  | "perceive"
  | "refine"
  | "act"
  | "speak"
  | "done"
  | "error";

export interface CrewAgentDef {
  id: string;
  name: string;
  role: string;
  /** What this agent is allowed to do. */
  responsibilities: string[];
  /** What it must never do. */
  constraints: string[];
  cost: "free" | "llm" | "os";
  latency: "instant" | "low" | "high";
}

/** Formal roster — used for logs, UI stage labels, and future tooling. */
export const CREW_AGENTS: CrewAgentDef[] = [
  {
    id: "intent",
    name: "IntentAgent",
    role: "Route the user utterance to the right specialist path",
    responsibilities: [
      "Classify: describe | find | click | chat",
      "Decide whether a real OS click is requested",
      "Zero LLM cost — pure heuristics",
    ],
    constraints: [
      "Never call the vision model",
      "Never move the mouse",
    ],
    cost: "free",
    latency: "instant",
  },
  {
    id: "perceive",
    name: "PerceiveAgent",
    role: "See the screen and produce structured grounding or a description",
    responsibilities: [
      "Capture screenshots (with Neo chrome hidden)",
      "describeScreen() for describe intent (plain prose)",
      "Grounded JSON query for find/click",
      "Reject broken 'doesn't match query' templates",
    ],
    constraints: [
      "Must not invent UI not visible in images",
      "Must use image-space coordinates for targets",
    ],
    cost: "llm",
    latency: "high",
  },
  {
    id: "plan",
    name: "PlanAgent",
    role: "Break compound voice commands into ordered atomic tools",
    responsibilities: [
      "Detect multi-step workflows (open → navigate → search → play)",
      "Emit PlanStep[] / ToolCall[] without an LLM when heuristics match",
      "Keep step labels human-readable for UI/logs",
      "Optional LLM replan when ReAct is stuck (planReactNext)",
    ],
    constraints: ["Never move the mouse itself", "Never call vision for planning"],
    cost: "free",
    latency: "instant",
  },
  {
    id: "react",
    name: "AgencyRuntime",
    role: "Agency orchestrator multi-step desktop autonomy (replaced ReAct)",
    responsibilities: [
      "Orchestrator plans tools; Act/Perceive specialists execute",
      "Execute tools: open_path, open_app, click_uia, type_text, hotkey, …",
      "Observe UIA after each action; recover on soft-fail",
      "Stop when goal complete or max steps",
    ],
    constraints: [
      "Max steps from NEO_REACT_MAX_STEPS",
      "Prefer UIA over free vision clicks",
      "Consult personas never run OS tools",
    ],
    cost: "os",
    latency: "low",
  },
  {
    id: "act",
    name: "ActAgent",
    role: "Embody the decision with a living cursor — point, animate, optionally click",
    responsibilities: [
      "Drive overlay brain-cursor with fluid motion",
      "Move the real OS cursor along a snappy path",
      "Click when intent/action requires it",
      "Run multi-step ReAct / executor (open / type / UIA click)",
      "Alt+F4 fallback for close when no target",
    ],
    constraints: [
      "Respect autoClickEnabled setting",
      "Prefer verify before click when confidence is borderline",
    ],
    cost: "os",
    latency: "low",
  },
  {
    id: "speak",
    name: "SpeakAgent",
    role: "Speak a short natural answer after action",
    responsibilities: [
      "TTS via configured provider (edge/local/cartesia…)",
      "Keep spoken text concise; full text stays in chat",
    ],
    constraints: ["Must not block forever on TTS failure — fall back"],
    cost: "free",
    latency: "low",
  },
];

export function routeIntent(transcript: string): IntentResult {
  return classifyIntent(transcript);
}

export function stageLabel(stage: CrewStage, intent?: AgentIntent): string {
  switch (stage) {
    case "intent":
      return intent === "describe"
        ? "Looking at your screen"
        : intent === "task"
          ? "Planning your task"
          : intent === "click"
            ? "Understanding the action"
            : intent === "find"
              ? "Looking for the control"
              : "Understanding";
    case "capture":
      return "Looking…";
    case "perceive":
      return "Understanding…";
    case "refine":
      return "Checking the target…";
    case "act":
      return "Acting…";
    case "speak":
      return "Answering…";
    case "done":
      return "";
    case "error":
      return "Something went wrong";
    default:
      return stage;
  }
}

export function logCrewAgent(_agentId: string, _message: string): void {
  // Intentionally quiet — keep hot path free of console noise.
}
