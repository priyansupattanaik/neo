import { findAgencyAgent, getAgencyCatalog } from "./catalog";
import type {
  AgencyAgent,
  AgencyAgentSummary,
  AgencyCommand,
} from "./types";

/**
 * Manages Agency roster selection inside Neo.
 * Runtime agents are descriptive (Neo already runs them).
 * Consult agents can be activated to shape chat advice — not OS control.
 */
export class AgencyManager {
  private activeId: string | null = null;

  list(): AgencyAgentSummary[] {
    return getAgencyCatalog().map((a) => ({
      id: a.id,
      name: a.name,
      division: a.division,
      mode: a.mode,
      source: a.source,
      specialty: a.specialty,
      active: this.activeId === a.id,
    }));
  }

  get(id: string): AgencyAgent | null {
    return getAgencyCatalog().find((a) => a.id === id) || null;
  }

  getActive(): AgencyAgent | null {
    if (!this.activeId) return null;
    return this.get(this.activeId);
  }

  activate(query: string): { ok: boolean; agent?: AgencyAgent; error?: string } {
    const agent = findAgencyAgent(query);
    if (!agent) {
      return {
        ok: false,
        error: `No agent matched “${query}”. Say “list agents” to see the roster.`,
      };
    }
    if (agent.mode === "runtime") {
      // Runtime crew is always on; "activate" just documents which stage
      this.activeId = agent.id;
      return {
        ok: true,
        agent,
      };
    }
    this.activeId = agent.id;
    return { ok: true, agent };
  }

  deactivate(): void {
    this.activeId = null;
  }

  /** Detect management commands without LLM. */
  parseCommand(text: string): AgencyCommand | null {
    const t = (text || "").trim();
    if (!t) return null;

    if (
      /^(list\s+agents?|show\s+agents?|agency\s+roster|what\s+agents?)\b/i.test(
        t
      ) ||
      /^agents?\s*\??$/i.test(t)
    ) {
      return { type: "list" };
    }
    if (
      /^(agency\s+help|help\s+agents?|how\s+(do\s+i\s+)?(use|manage)\s+agents?)\b/i.test(
        t
      )
    ) {
      return { type: "help" };
    }
    if (
      /^(which\s+agent|active\s+agent|agent\s+status|who\s+is\s+active)\b/i.test(
        t
      )
    ) {
      return { type: "status" };
    }
    if (
      /^(deactivate\s+agent|clear\s+agent|disable\s+agent|stop\s+agent)\b/i.test(
        t
      )
    ) {
      return { type: "deactivate" };
    }
    const act = t.match(
      /^(?:activate|use|switch\s+to)\s+(?:the\s+)?(.+?)(?:\s+agent)?\s*$/i
    );
    if (act?.[1]) {
      return { type: "activate", query: act[1].trim() };
    }
    return null;
  }

  formatList(): string {
    const items = this.list();
    const runtime = items.filter((a) => a.mode === "runtime");
    const consult = items.filter((a) => a.mode === "consult");
    const lines: string[] = [
      "Neo Agency roster",
      "",
      "Runtime (desktop — always available, executes OS actions):",
      ...runtime.map(
        (a) =>
          `  • ${a.name} — ${a.specialty}${a.active ? "  [focus]" : ""}`
      ),
      "",
      "Consult (advice only — from agency-agents personas; no OS control):",
      ...consult.map(
        (a) =>
          `  • ${a.name} — ${a.specialty}${a.active ? "  [active]" : ""}`
      ),
      "",
      "Commands: list agents · activate <name> · deactivate agent · agent status",
      "Desktop clicks/opens always use Neo runtime, never a consult persona.",
    ];
    return lines.join("\n");
  }

  formatHelp(): string {
    return [
      "Agency management (msitarzewski/agency-agents personas + Neo runtime)",
      "",
      "• list agents — show runtime crew + consult specialists",
      "• activate <name> — focus a consult persona for chat advice",
      "• deactivate agent — clear consult focus",
      "• agent status — who is active",
      "",
      "Important: Agency personas do not control Windows. Only Neo runtime",
      "(Intent / Plan / ReAct / Act / Speak) can open apps, click, or type.",
      "Consult agents answer design/voice/architecture questions only.",
    ].join("\n");
  }

  formatActivate(agent: AgencyAgent): string {
    if (agent.mode === "runtime") {
      return [
        `Focused runtime stage: ${agent.name}.`,
        agent.specialty,
        "This stage already runs automatically when you give desktop commands.",
        "Capabilities:",
        ...agent.capabilities.map((c) => `  • ${c}`),
        "Constraints:",
        ...agent.constraints.map((c) => `  • ${c}`),
      ].join("\n");
    }
    return [
      `Activated consult agent: ${agent.name} (${agent.division}).`,
      agent.specialty,
      "Mode: advice only — will not click or open apps.",
      "Say “deactivate agent” to clear. Desktop tasks still use Neo runtime.",
    ].join("\n");
  }

  formatStatus(): string {
    const a = this.getActive();
    if (!a) {
      return "No consult agent active. Desktop runtime crew is always on. Say “list agents” or “activate <name>”.";
    }
    return `Active: ${a.name} [${a.mode}] — ${a.specialty}`;
  }
}

let singleton: AgencyManager | null = null;

export function getAgencyManager(): AgencyManager {
  if (!singleton) singleton = new AgencyManager();
  return singleton;
}
