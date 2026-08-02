/**
 * Agency desktop runtime — replaces ReAct as the multi-step executor.
 *
 * Hierarchical pipeline (agency-agents Orchestrator pattern):
 *   Orchestrator plans → Act specialist runs tools → observe/verify → recover
 *
 * Still uses Neo OS tools (open_path, click_uia, …). Consult personas do not
 * execute OS actions; this runtime is the only desktop executor.
 */
import { planTaskHeuristic } from "../planner";
import {
  createAgentContext,
  executeTool,
  observeQuick,
  observationSignature,
  planStepsToTools,
  QuickObservation,
  ToolCall,
  ToolResult,
} from "../tools";
import { logCrewAgent } from "../crew";
import { neoConfig } from "../../config/neo-config";

export { planStepsToTools } from "../tools";

export interface AgencyStepLog {
  index: number;
  call: ToolCall;
  result: ToolResult;
  observation?: QuickObservation;
  verified: boolean;
  note?: string;
  agentId?: string;
}

export interface AgencyResult {
  ok: boolean;
  summary: string;
  steps: AgencyStepLog[];
  finalObservation?: QuickObservation;
}

export interface AgencyRunOptions {
  autoClick?: boolean;
  isCancelled?: () => boolean;
  maxSteps?: number;
  onStep?: (info: {
    index: number;
    total: number;
    label: string;
    phase: "act" | "observe" | "recover" | "done";
    agentId?: string;
  }) => void;
  planNext?: (ctx: {
    goal: string;
    history: AgencyStepLog[];
    observation: QuickObservation;
    remainingHints: string[];
  }) => Promise<ToolCall | null>;
}

function specialistForTool(tool: string): string {
  switch (tool) {
    case "open_path":
    case "open_app":
    case "open_url":
    case "focus_window":
      return "neo-act";
    case "click_uia":
    case "type_text":
    case "hotkey":
      return "neo-act";
    case "observe":
    case "wait":
      return "neo-perceive";
    case "done":
      return "agency-orchestrator";
    default:
      return "agency-orchestrator";
  }
}

function focusSpecialist(tool: string): string {
  return specialistForTool(tool);
}

/**
 * Run the Agency multi-step desktop pipeline for a natural-language goal.
 */
export async function runAgencyAgent(
  goal: string,
  opts: AgencyRunOptions = {}
): Promise<AgencyResult> {
  const maxSteps = opts.maxSteps ?? neoConfig().react?.maxSteps ?? 10;
  const autoClick = opts.autoClick !== false;
  const ctx = createAgentContext(autoClick);
  const logs: AgencyStepLog[] = [];

  const heuristic = planTaskHeuristic(goal);
  let queue: ToolCall[] = planStepsToTools(heuristic.steps);
  logCrewAgent(
    "Orchestrator",
    `goal="${goal.slice(0, 80)}" bootstrap=${queue.length} tools reason=${heuristic.reason}`
  );

  // Thin bootstrap (only observe / empty): ask planNext once before looping
  const onlyObserve =
    queue.length === 0 ||
    (queue.length === 1 && queue[0].tool === "observe");
  if (onlyObserve && opts.planNext) {
    try {
      const obs = await observeQuick();
      const next = await opts.planNext({
        goal,
        history: [],
        observation: obs,
        remainingHints: [],
      });
      if (next && next.tool !== "done") {
        queue = [next];
        logCrewAgent("Orchestrator", `bootstrap via planNext: ${next.tool}`);
      }
    } catch {
      /* keep observe bootstrap */
    }
  }

  if (queue.length === 0) {
    queue = [{ tool: "observe", label: "Look at current UI" }];
  }

  let stuckCount = 0;
  const failedActionCounts = new Map<string, number>();
  let previousStateHash = "";
  let unchangedStateCount = 0;
  let i = 0;

  while (queue.length > 0 && i < maxSteps) {
    if (opts.isCancelled?.()) {
      logs.push({
        index: i + 1,
        call: { tool: "done", label: "Cancelled stale task" },
        result: { ok: false, detail: "superseded by a newer request" },
        verified: false,
        note: "stale trace cancelled",
        agentId: "agency-orchestrator",
      });
      break;
    }
    const call = queue.shift()!;
    i += 1;
    const agentId = focusSpecialist(call.tool);
    const callKey = actionKey(call);
    if ((failedActionCounts.get(callKey) || 0) >= 2) {
      logs.push({
        index: i,
        call,
        result: {
          ok: false,
          detail: "same failed action reached the two-attempt limit",
        },
        verified: false,
        note: "loop prevented",
        agentId,
      });
      // Drop only this repeated action; keep later planned steps when present
      if (queue.length === 0) break;
      continue;
    }

    opts.onStep?.({
      index: i,
      total: Math.min(maxSteps, i + queue.length),
      label: call.label,
      phase: "act",
      agentId,
    });

    const result = await executeTool(call, ctx);

    let observation: QuickObservation;
    if (call.tool === "done") {
      observation = { elementCount: 0, topNames: [], windowTitles: [], ms: 0 };
    } else {
      opts.onStep?.({
        index: i,
        total: Math.min(maxSteps, i + queue.length),
        label: `Observe after: ${call.label}`,
        phase: "observe",
        agentId: "neo-perceive",
      });
      observation = await observeQuick();
    }

    // Passive tools (wait/observe/focus) often leave the UIA hash unchanged after
    // open. Counting them as "stuck" aborted multi-step plans after one action.
    const passive =
      call.tool === "wait" ||
      call.tool === "observe" ||
      call.tool === "done" ||
      call.tool === "focus_window";
    if (!passive) {
      const currentStateHash = observationStateHash(observation);
      unchangedStateCount =
        previousStateHash !== "" && currentStateHash === previousStateHash
          ? unchangedStateCount + 1
          : 0;
      previousStateHash = currentStateHash;
    }

    const verified = verifyToolPostcondition(call, result, observation, goal);
    // Soft-fail: tool succeeded but postcondition is loose (common right after open)
    const softFail = result.ok && !verified;
    const hardFail = !result.ok;
    const note = verified ? "ok" : softFail ? "verify soft-fail" : "failed";
    if (hardFail || (!softFail && !verified)) {
      failedActionCounts.set(callKey, (failedActionCounts.get(callKey) || 0) + 1);
    }
    // Soft postcondition misses should not burn the two-attempt budget
    if (softFail) {
      /* keep planned queue moving */
    }

    // Never drop remaining planned tools just because focus/open left UI hash stable.
    // Only stop on frozen UI when there is nothing left to run (replan path).
    if (
      unchangedStateCount >= 2 &&
      !passive &&
      result.data?.dryRun !== true &&
      queue.length === 0
    ) {
      logs.push({
        index: i,
        call,
        result,
        observation,
        verified: false,
        note: "two unchanged observation hashes; loop stopped",
        agentId,
      });
      break;
    }

    if (
      hardFail &&
      call.tool !== "done" &&
      call.tool !== "observe"
    ) {
      const recovery = buildRecovery(call, result, observation, goal);
      if (recovery.length) {
        opts.onStep?.({
          index: i,
          total: i + recovery.length + queue.length,
          label: `Recover: ${recovery[0].label}`,
          phase: "recover",
          agentId: "agency-orchestrator",
        });
        if (opts.isCancelled?.()) {
          logs.push({
            index: i + 1,
            call: { tool: "done", label: "Cancelled stale recovery" },
            result: { ok: false, detail: "superseded by a newer request" },
            verified: false,
            note: "stale trace cancelled",
            agentId: "agency-orchestrator",
          });
          break;
        }
        const first = recovery[0];
        const rest = recovery.slice(1);
        const recAgent = focusSpecialist(first.tool);
        const recResult = await executeTool(first, ctx);
        const recObs = await observeQuick();
        const recVerified = verifyToolPostcondition(first, recResult, recObs, goal);
        logs.push({
          index: i,
          call,
          result,
          observation,
          verified: false,
          note: `failed; recovery ${first.tool}`,
          agentId,
        });
        i += 1;
        logs.push({
          index: i,
          call: first,
          result: recResult,
          observation: recObs,
          verified: recVerified,
          note: recVerified ? "recovered" : "recovery incomplete",
          agentId: recAgent,
        });
        if (rest.length) queue = [...rest, ...queue];
        if (recResult.ok && recVerified) stuckCount = 0;
        else stuckCount += 1;
        if (stuckCount >= 3) {
          const next = await maybeLlmNext(opts, goal, logs, recObs, queue);
          if (next) {
            queue.unshift(next);
            stuckCount = 0;
          } else if (queue.length === 0) {
            break;
          } else {
            stuckCount = 0; // keep executing remaining planned steps
          }
        }
        continue;
      }
      stuckCount += 1;
    } else if (result.ok) {
      stuckCount = 0;
    }

    logs.push({ index: i, call, result, observation, verified: verified || softFail, note, agentId });

    if (call.tool === "done" || result.data?.done) break;

    if (queue.length === 0) {
      if (goalSeemsComplete(goal, logs, observation)) break;
      const next = await maybeLlmNext(opts, goal, logs, observation, queue);
      if (next) {
        queue.push(next);
        continue;
      }
      const finisher = heuristicFinisher(goal, logs, observation);
      if (finisher) {
        queue.push(finisher);
        continue;
      }
      break;
    }

    if (stuckCount >= 3) {
      const next = await maybeLlmNext(opts, goal, logs, observation, queue);
      if (next) {
        queue.unshift(next);
        stuckCount = 0;
      } else {
        // Planned steps remain — do not abort the whole multi-step run
        stuckCount = 0;
      }
    }
  }

  // Skip extra full rescan when last step already observed (latency)
  const lastObs = logs.at(-1)?.observation;
  const finalObservation =
    lastObs && logs.at(-1)?.call.tool !== "done"
      ? lastObs
      : await observeQuick();
  const ok = agencyOverallOk(logs);
  const summary = buildSummary(goal, logs, ok);

  opts.onStep?.({
    index: logs.length,
    total: logs.length,
    label: "Done",
    phase: "done",
    agentId: "agency-orchestrator",
  });

  return { ok, summary, steps: logs, finalObservation };
}

export function observationStateHash(observation: QuickObservation): string {
  const normalize = (values: string[]) =>
    [...new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean))].sort();
  return JSON.stringify({
    foreground: observation.foreground?.hwnd || "",
    title: observation.foreground?.title || "",
    windows: normalize(observation.windowTitles),
    names: normalize(observation.topNames),
  });
}

export function actionKey(call: ToolCall): string {
  const args = Object.entries(call.args || {}).sort(([left], [right]) =>
    left.localeCompare(right)
  );
  return JSON.stringify([call.tool, args]);
}

export function agencyOverallOk(logs: AgencyStepLog[]): boolean {
  const actionable = logs.filter(
    (log) =>
      log.call.tool !== "wait" &&
      log.call.tool !== "observe" &&
      log.call.tool !== "done"
  );
  if (!actionable.length) return logs.some((log) => log.result.ok);
  // Soft verify notes are acceptable; only hard tool failures fail the run
  const hardFails = actionable.filter((log) => !log.result.ok);
  const anyOk = actionable.some((log) => log.result.ok);
  return anyOk && hardFails.length === 0;
}

export function verifyToolPostcondition(
  call: ToolCall,
  result: ToolResult,
  obs: QuickObservation,
  _goal: string
): boolean {
  if (!result.ok) return false;
  if (result.data?.dryRun === true) return true;
  if (call.tool === "done" || call.tool === "wait" || call.tool === "observe") return true;

  const foreground = obs.foreground;
  const foregroundBlob = `${foreground?.processName || ""} ${foreground?.title || ""}`.toLowerCase();
  const observationBlob = `${foregroundBlob} ${obs.windowTitles.join(" ")} ${obs.topNames.join(" ")}`.toLowerCase();
  const expectedProcess = String(result.data?.processName || call.args?.process || "")
    .replace(/\.exe$/i, "")
    .toLowerCase();
  const processMatches =
    !!foreground?.visible && !!expectedProcess && foregroundBlob.includes(expectedProcess);

  if (call.tool === "open_path") {
    const target = String(call.args?.path || result.data?.path || "");
    const drive = target.match(/^([a-z]):/i)?.[1]?.toLowerCase();
    const folder = target.replace(/^[a-z]:\\/i, "").split(/\\/)[0].toLowerCase();
    return (
      !!foreground?.visible &&
      (foregroundBlob.includes("explorer") ||
        (!!drive && observationBlob.includes(`${drive}:`)) ||
        (folder.length > 1 && observationBlob.includes(folder)))
    );
  }

  if (call.tool === "open_app" || call.tool === "open_url" || call.tool === "focus_window") {
    const hints = Array.isArray(call.args?.titleHints)
      ? call.args.titleHints.map(String)
      : [];
    return (
      processMatches ||
      (!!foreground?.visible &&
        hints.some((hint) => foregroundBlob.includes(hint.toLowerCase())))
    );
  }

  if (call.tool === "click_uia") {
    const method = String(result.data?.method || "");
    if (method === "point") {
      const x = Number(result.data?.physCx);
      const y = Number(result.data?.physCy);
      return (
        !!obs.cursor &&
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Math.hypot(obs.cursor.x - x, obs.cursor.y - y) <= 12
      );
    }
    const beforeHash = String(result.data?.beforeHash || "");
    return !!beforeHash && observationSignature(obs) !== beforeHash;
  }

  if (call.tool === "type_text") {
    const text = String(result.data?.text || call.args?.text || "").toLowerCase();
    const beforeHash = String(result.data?.beforeHash || "");
    return (
      (!!text && observationBlob.includes(text)) ||
      (!!beforeHash && observationSignature(obs) !== beforeHash)
    );
  }

  if (call.tool === "hotkey") {
    const beforeHash = String(result.data?.beforeHash || "");
    return !!beforeHash && observationSignature(obs) !== beforeHash;
  }

  return false;
}

function buildRecovery(
  call: ToolCall,
  result: ToolResult,
  _obs: QuickObservation,
  goal: string
): ToolCall[] {
  const out: ToolCall[] = [];

  if (call.tool === "open_path") {
    const path = String(call.args?.path || "");
    const m = path.match(/^([a-z]:\\)(.+)$/i);
    if (m && m[2]) {
      const drive = m[1];
      const rest = m[2];
      const folder = rest.split(/\\/)[0];
      out.push({ tool: "open_path", label: `Recover: open ${drive}`, args: { path: drive } });
      out.push({ tool: "wait", label: "Wait for Explorer", args: { ms: 600 } });
      out.push({
        tool: "focus_window",
        label: "Focus Explorer",
        args: {
          process: "explorer",
          titleHints: ["file explorer", "explorer", drive.replace("\\", "")],
        },
      });
      out.push({
        tool: "click_uia",
        label: `Open folder “${folder}”`,
        args: { query: folder, click: true },
      });
      return out;
    }
    out.push({
      tool: "open_path",
      label: "Recover: This PC",
      args: { path: "shell:MyComputerFolder" },
    });
    return out;
  }

  if (call.tool === "click_uia") {
    const q = String(call.args?.query || "");
    out.push({ tool: "wait", label: "Wait for UI", args: { ms: 500 } });
    out.push({ tool: "observe", label: "Re-scan UI" });
    if (q) {
      out.push({
        tool: "click_uia",
        label: `Retry click “${q}”`,
        args: { query: q, click: true, timeoutMs: 9000 },
      });
    }
    return out;
  }

  if (call.tool === "open_app") {
    out.push({ tool: "wait", label: "Wait for app", args: { ms: 800 } });
    out.push({
      tool: "focus_window",
      label: "Focus app",
      args: {
        process: String(call.args?.app || ""),
        titleHints: [String(call.args?.app || "")],
      },
    });
    return out;
  }

  const folderMatch = goal.match(
    /\bfolder\s+(?:called|named)\s+["']?([A-Za-z0-9][\w .'-]{0,40})/i
  );
  if (folderMatch) {
    out.push({
      tool: "click_uia",
      label: `Find folder “${folderMatch[1].trim()}”`,
      args: { query: folderMatch[1].trim(), click: true },
    });
  }

  void result;
  return out;
}

function goalSeemsComplete(
  goal: string,
  logs: AgencyStepLog[],
  obs: QuickObservation
): boolean {
  if (!logs.length) return false;
  const anyFail = logs.some((l) => !l.result.ok && l.call.tool !== "observe");
  if (anyFail) return false;
  const acted = logs.some(
    (l) =>
      l.result.ok &&
      (l.call.tool === "open_path" ||
        l.call.tool === "open_app" ||
        l.call.tool === "open_url" ||
        l.call.tool === "click_uia" ||
        l.call.tool === "type_text")
  );
  if (!acted) return false;

  const folder = goal.match(
    /\bfolder\s+(?:called|named)\s+["']?([A-Za-z0-9][\w .'-]{0,40})/i
  );
  if (folder) {
    const name = folder[1].trim().toLowerCase();
    const blob = (
      obs.windowTitles.join(" ") +
      " " +
      obs.topNames.join(" ") +
      " " +
      logs.map((l) => l.result.detail).join(" ")
    ).toLowerCase();
    if (blob.includes(name) || logs.some((l) => l.note === "recovered")) return true;
    if (
      logs.some(
        (l) =>
          l.call.tool === "open_path" &&
          l.result.ok &&
          String(l.call.args?.path || "")
            .toLowerCase()
            .includes(name)
      )
    ) {
      return true;
    }
    return false;
  }
  return true;
}

function heuristicFinisher(
  goal: string,
  logs: AgencyStepLog[],
  _obs: QuickObservation
): ToolCall | null {
  const folder = goal.match(
    /\bfolder\s+(?:called|named)\s+["']?([A-Za-z0-9][\w .'-]{0,40})/i
  );
  if (folder) {
    const name = folder[1].trim();
    const already = logs.some(
      (l) =>
        l.call.tool === "click_uia" &&
        String(l.call.args?.query || "")
          .toLowerCase()
          .includes(name.toLowerCase())
    );
    if (!already) {
      return {
        tool: "click_uia",
        label: `Open folder “${name}”`,
        args: { query: name, click: true },
      };
    }
  }
  return null;
}

async function maybeLlmNext(
  opts: AgencyRunOptions,
  goal: string,
  logs: AgencyStepLog[],
  observation: QuickObservation,
  queue: ToolCall[]
): Promise<ToolCall | null> {
  if (!opts.planNext) return null;
  const next = await opts.planNext({
    goal,
    history: logs,
    observation,
    remainingHints: queue.map((q) => q.label),
  });
  if (!next || next.tool === "done") return null;
  return next;
}

function buildSummary(goal: string, logs: AgencyStepLog[], ok: boolean): string {
  const lines = logs
    .filter((l) => l.call.tool !== "wait" && l.call.tool !== "observe")
    .map((l) => {
      const mark = l.result.ok ? "✓" : "✗";
      return `${mark} ${l.call.label}: ${l.result.detail}`;
    });
  if (!lines.length) {
    return ok ? `Finished goal: ${goal}` : `Could not complete: ${goal}`;
  }
  const dryRun = logs.some((log) => log.result.data?.dryRun === true);
  if (dryRun) return "Dry-run complete — targets resolved; no input was sent.";
  return ok
    ? `Done — completed ${lines.filter((line) => line.startsWith("✓")).length} action(s).`
    : "Partially finished — check failed steps.";
}

export function formatAgencyAnswer(goal: string, result: AgencyResult): string {
  const lines = result.steps
    .filter((l) => l.call.tool !== "wait")
    .map((l) => {
      if (!l.result.ok) return `✗ ${l.call.label}: ${l.result.detail}`;
      const note =
        l.note === "recovered"
          ? " (recovered)"
          : l.note === "ok"
            ? ""
            : l.note
              ? ` — ${l.note}`
              : "";
      const who = l.agentId ? ` [${l.agentId.replace(/^neo-|^agency-/, "")}]` : "";
      return `✓ ${l.call.label}${note}${who}`;
    });
  return (`Here's what I did:\n` + lines.join("\n") + `\n\n${result.summary}`).trim();
}
