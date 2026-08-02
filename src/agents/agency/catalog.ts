/**
 * Tiny runtime roster for list/activate bookkeeping.
 * No consult personas — Neo is one pipeline, not a multi-agent product.
 */
import type { AgencyAgent } from "./types";

const RUNTIME: AgencyAgent[] = [
  {
    id: "agency-orchestrator",
    name: "Orchestrator",
    division: "Neo",
    source: "neo-runtime",
    mode: "runtime",
    specialty: "Multi-step tool queue",
    whenToUse: "Runs open/click/type sequences",
    capabilities: ["Plan steps", "Recover soft failures"],
    constraints: ["OS tools only"],
  },
  {
    id: "neo-act",
    name: "Act",
    division: "Neo",
    source: "neo-runtime",
    mode: "runtime",
    specialty: "Desktop actions",
    whenToUse: "open / click / type / hotkey",
    capabilities: ["executeTool"],
    constraints: ["No free-form chat"],
  },
  {
    id: "neo-perceive",
    name: "Perceive",
    division: "Neo",
    source: "neo-runtime",
    mode: "runtime",
    specialty: "UIA observe after steps",
    whenToUse: "Post-action observation",
    capabilities: ["observeQuick"],
    constraints: ["No OS input"],
  },
  {
    id: "neo-react",
    name: "AgencyRuntime",
    division: "Neo",
    source: "neo-runtime",
    mode: "runtime",
    specialty: "Multi-step desktop loop",
    whenToUse: "Same as orchestrator",
    capabilities: ["runAgencyAgent"],
    constraints: ["No vision unless tools need it"],
  },
];

export function getAgencyCatalog(): AgencyAgent[] {
  return RUNTIME;
}

export function findAgencyAgent(query: string): AgencyAgent | null {
  const q = (query || "").trim().toLowerCase();
  if (!q) return null;
  return (
    RUNTIME.find(
      (a) =>
        a.id.toLowerCase() === q ||
        a.name.toLowerCase() === q ||
        a.id.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q)
    ) || null
  );
}
