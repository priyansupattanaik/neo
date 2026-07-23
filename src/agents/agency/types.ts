/**
 * Agency agent types.
 *
 * Source of inspiration: msitarzewski/agency-agents (MIT) — a roster of
 * specialist *personas* (markdown prompts for coding tools), not a runtime
 * framework. Neo keeps its own OS crew for desktop control; Agency personas
 * are consult-only unless mapped to a Neo runtime crew id.
 */

export type AgencyMode = "runtime" | "consult";

export type AgencySource = "neo-runtime" | "agency-agents";

export interface AgencyAgent {
  id: string;
  name: string;
  division: string;
  source: AgencySource;
  mode: AgencyMode;
  specialty: string;
  whenToUse: string;
  /** Hard capability list — never invent tools beyond this. */
  capabilities: string[];
  /** Hard "must not" list to reduce hallucinations. */
  constraints: string[];
  /**
   * Compact system prompt for consult-mode LLM calls.
   * Runtime agents omit this (they execute code, not free-form chat).
   */
  systemPrompt?: string;
  /** When mode=runtime, the Neo crew stage this represents. */
  runtimeCrewId?: string;
}

export interface AgencyAgentSummary {
  id: string;
  name: string;
  division: string;
  mode: AgencyMode;
  source: AgencySource;
  specialty: string;
  active: boolean;
}

export type AgencyCommand =
  | { type: "list" }
  | { type: "status" }
  | { type: "activate"; query: string }
  | { type: "deactivate" }
  | { type: "help" };
