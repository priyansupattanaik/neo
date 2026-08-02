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
    return [
      "Neo pipeline (one stack):",
      ...items.map(
        (a) => `  • ${a.name} — ${a.specialty}${a.active ? "  [focus]" : ""}`
      ),
      "",
      "Just say what to do (open / click / type / describe / circle).",
      "Commands: list agents · agent status",
    ].join("\n");
  }

  formatHelp(): string {
    return [
      "Neo is a single desktop companion — not a multi-agent IDE.",
      "",
      "• list agents — show pipeline stages",
      "• agent status — current focus (optional)",
      "",
      "Desktop work: open apps, click UI, type, multi-step tasks, circle-explain.",
      "Voice: Cartesia TTS · vision: UIA first, then screenshot when needed.",
    ].join("\n");
  }

  formatActivate(agent: AgencyAgent): string {
    if (agent.mode === "runtime") {
      return [
        `Stage: ${agent.name}.`,
        agent.specialty,
        "Runs automatically on desktop commands — no need to activate.",
      ].join("\n");
    }
    return [
      `Selected: ${agent.name}.`,
      agent.specialty,
      "Note: Neo no longer uses separate consult personas for chat.",
      "Say “deactivate agent” to clear. Desktop tasks still use Neo runtime.",
    ].join("\n");
  }

  formatStatus(): string {
    const a = this.getActive();
    if (!a) return "Neo pipeline is on. Say what to open, click, or type.";
    return `Focus: ${a.name} — ${a.specialty}`;
  }
}

let singleton: AgencyManager | null = null;

export function getAgencyManager(): AgencyManager {
  if (!singleton) singleton = new AgencyManager();
  return singleton;
}
