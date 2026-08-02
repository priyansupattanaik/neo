/**
 * Minimal stage labels + logger for the single pipeline:
 * intent → (multi-step tools | UIA/vision) → speak
 */
import type { AgentIntent } from "./intent";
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

export function stageLabel(stage: CrewStage, intent?: AgentIntent): string {
  switch (stage) {
    case "intent":
      if (intent === "describe") return "Looking at your screen";
      if (intent === "task") return "Planning your task";
      if (intent === "click") return "Understanding the action";
      if (intent === "find") return "Looking for the control";
      return "Understanding";
    case "capture":
      return "Looking…";
    case "perceive":
      return "Understanding…";
    case "refine":
      return "Checking the target…";
    case "act":
      return "Acting…";
    case "speak":
      return "Neo · Answering…";
    case "error":
      return "Something went wrong";
    default:
      return "";
  }
}

/**
 * Trace-scoped crew log. Emits only when a turn trace is active so idle
 * startup stays quiet, but long tasks remain diagnosable.
 */
export function logCrewAgent(agentId: string, message: string): void {
  const tid = currentTraceId();
  if (!tid) return;
  console.log(`Crew/${agentId}/trace=${tid} ${message}`);
}
