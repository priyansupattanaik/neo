/**
 * ReAct desktop agent — observe → act → verify → recover/replan.
 *
 * Pipeline:
 *   1. Bootstrap tool queue from heuristic plan (free) or seed tools
 *   2. Execute one tool
 *   3. Observe desktop (UIA)
 *   4. Verify expected outcome; on fail inject recovery tools
 *   5. Optional LLM next-action when stuck (if planner provided)
 *   6. Stop on done / max steps / empty queue
 *
 * ponytail: verify is soft (elementCount/title tokens) — ceiling is false
 * positives after open. Upgrade: window-title + process-id hard checks.
 */
import { planTaskHeuristic } from "./planner";
import {
  createAgentContext,
  executeTool,
  observeQuick,
  observationSignature,
  planStepsToTools,
  QuickObservation,
  ToolCall,
  ToolResult,
} from "./tools";
import { logCrewAgent } from "./crew";
import { neoConfig } from "../config/neo-config";

/** Re-export so verify scripts / callers keep importing from react. */
export { planStepsToTools } from "./tools";

export interface ReactStepLog {
  index: number;
  call: ToolCall;
  result: ToolResult;
  observation?: QuickObservation;
  verified: boolean;
  note?: string;
}

export interface ReactResult {
  ok: boolean;
  summary: string;
  steps: ReactStepLog[];
  finalObservation?: QuickObservation;
}

export interface ReactOptions {
  autoClick?: boolean;
  /** True when a newer user request supersedes this run. */
  isCancelled?: () => boolean;
  maxSteps?: number;
  onStep?: (info: {
    index: number;
    total: number;
    label: string;
    phase: "act" | "observe" | "recover" | "done";
  }) => void;
  /**
   * Optional LLM planner when heuristic queue is empty/stuck.
   * Receives goal + history + observation; returns next tool or null.
   */
  planNext?: (ctx: {
    goal: string;
    history: ReactStepLog[];
    observation: QuickObservation;
    remainingHints: string[];
  }) => Promise<ToolCall | null>;
}

/**
 * Run the full ReAct loop for a natural-language desktop goal.
 */
export async function runReactAgent(
  goal: string,
  opts: ReactOptions = {}
): Promise<ReactResult> {
  const maxSteps =
    opts.maxSteps ??
    neoConfig().react?.maxSteps ??
    10;
  const autoClick = opts.autoClick !== false;
  const ctx = createAgentContext(autoClick);
  const logs: ReactStepLog[] = [];

  // --- Bootstrap from free heuristic planner ---
  const heuristic = planTaskHeuristic(goal);
  let queue: ToolCall[] = planStepsToTools(heuristic.steps);
  logCrewAgent(
    "ReAct",
    `goal="${goal.slice(0, 80)}" bootstrap=${queue.length} tools reason=${heuristic.reason}`
  );
  for (const t of queue) {
    logCrewAgent("ReAct", `  queue: ${t.tool} — ${t.label}`);
  }

  // If planner produced nothing useful, seed a generic observe + done path
  if (queue.length === 0) {
    queue = [
      {
        tool: "observe",
        label: "Look at current UI",
      },
    ];
  }

  let stuckCount = 0;
  const failedActionCounts = new Map<string, number>();
  let previousStateHash = "";
  let unchangedStateCount = 0;
  let i = 0;

  while (queue.length > 0 && i < maxSteps) {
    if (opts.isCancelled?.()) {
      logs.push({ index: i + 1, call: { tool: "done", label: "Cancelled stale task" }, result: { ok: false, detail: "superseded by a newer request" }, verified: false, note: "stale trace cancelled" });
      break;
    }
    const call = queue.shift()!;
    i += 1;
    const callKey = actionKey(call);
    if ((failedActionCounts.get(callKey) || 0) >= 2) {
      logs.push({ index: i, call, result: { ok: false, detail: "same failed action reached the two-attempt limit" }, verified: false, note: "loop prevented" });
      break;
    }

    opts.onStep?.({
      index: i,
      total: Math.min(maxSteps, i + queue.length),
      label: call.label,
      phase: "act",
    });

    // Execute
    const result = await executeTool(call, ctx);

    // Observe
    opts.onStep?.({
      index: i,
      total: Math.min(maxSteps, i + queue.length),
      label: `Observe after: ${call.label}`,
      phase: "observe",
    });
    const observation = await observeQuick();
    const currentStateHash = observationStateHash(observation);
    unchangedStateCount = currentStateHash === previousStateHash ? unchangedStateCount + 1 : 0;
    previousStateHash = currentStateHash;

    // Verify
    const verified = verifyToolPostcondition(call, result, observation, goal);
    const note = verified ? "ok" : "verify soft-fail";
    if (!result.ok || !verified) failedActionCounts.set(callKey, (failedActionCounts.get(callKey) || 0) + 1);

    if (unchangedStateCount >= 2 && call.tool !== "wait" && call.tool !== "observe" && result.data?.dryRun !== true) {
      logs.push({ index: i, call, result, observation, verified: false, note: "two unchanged observation hashes; loop stopped" });
      break;
    }

    // Recovery injection
    if ((!result.ok || !verified) && call.tool !== "done" && call.tool !== "observe") {
      const recovery = buildRecovery(call, result, observation, goal);
      if (recovery.length) {
        opts.onStep?.({
          index: i,
          total: i + recovery.length + queue.length,
          label: `Recover: ${recovery[0].label}`,
          phase: "recover",
        });
        logCrewAgent(
          "ReAct",
          `recovery after ${call.tool}: ${recovery.map((r) => r.tool).join(" → ")}`
        );
        // Run first recovery immediately, enqueue rest at front
        if (opts.isCancelled?.()) {
          logs.push({ index: i + 1, call: { tool: "done", label: "Cancelled stale recovery" }, result: { ok: false, detail: "superseded by a newer request" }, verified: false, note: "stale trace cancelled" });
          break;
        }
        const first = recovery[0];
        const rest = recovery.slice(1);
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
        });
        i += 1;
        logs.push({
          index: i,
          call: first,
          result: recResult,
          observation: recObs,
          verified: recVerified,
          note: recVerified ? "recovered" : "recovery incomplete",
        });
        if (rest.length) queue = [...rest, ...queue];
        if (recResult.ok && recVerified) {
          stuckCount = 0;
        } else {
          stuckCount += 1;
        }
        // skip normal log push (already pushed)
        if (stuckCount >= 3) {
          logCrewAgent("ReAct", "stuck threshold — trying LLM or abort");
          const next = await maybeLlmNext(opts, goal, logs, recObs, queue);
          if (next) {
            queue.unshift(next);
            stuckCount = 0;
          } else {
            break;
          }
        }
        continue;
      }
      stuckCount += 1;
    } else if (result.ok && verified) {
      stuckCount = 0;
    }

    logs.push({
      index: i,
      call,
      result,
      observation,
      verified,
      note,
    });

    if (call.tool === "done" || result.data?.done) {
      break;
    }

    // If queue empty but goal looks unfinished, try LLM or finish
    if (queue.length === 0) {
      if (goalSeemsComplete(goal, logs, observation)) {
        break;
      }
      const next = await maybeLlmNext(opts, goal, logs, observation, queue);
      if (next) {
        queue.push(next);
        continue;
      }
      // Heuristic finishers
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
        break;
      }
    }
  }

  const finalObservation = await observeQuick();
  const ok = reactOverallOk(logs);

  const summary = buildSummary(goal, logs, ok);
  logCrewAgent("ReAct", `done ok=${ok} steps=${logs.length} — ${summary}`);

  opts.onStep?.({
    index: logs.length,
    total: logs.length,
    label: "Done",
    phase: "done",
  });

  return {
    ok,
    summary,
    steps: logs,
    finalObservation,
  };
}

export function observationStateHash(observation: QuickObservation): string {
  const normalize = (values: string[]) => [...new Set(values.map(value => value.trim().toLowerCase()).filter(Boolean))].sort();
  return JSON.stringify({ foreground: observation.foreground?.hwnd || "", title: observation.foreground?.title || "", windows: normalize(observation.windowTitles), names: normalize(observation.topNames) });
}

export function actionKey(call: ToolCall): string {
  const args = Object.entries(call.args || {}).sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify([call.tool, args]);
}

export function loopStopReason(failedAttempts: number, unchangedStates: number): string | null {
  if (failedAttempts >= 2) return "same-action-limit";
  if (unchangedStates >= 2) return "unchanged-state-limit";
  return null;
}

export function reactOverallOk(logs: ReactStepLog[]): boolean {
  return logs.some(log => log.result.ok && log.verified) && !logs.some(log => !log.result.ok || !log.verified);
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
  const expectedProcess = String(result.data?.processName || call.args?.process || "").replace(/\.exe$/i, "").toLowerCase();
  const processMatches = !!foreground?.visible && !!expectedProcess && foregroundBlob.includes(expectedProcess);

  if (call.tool === "open_path") {
    const target = String(call.args?.path || result.data?.path || "");
    const drive = target.match(/^([a-z]):/i)?.[1]?.toLowerCase();
    const folder = target.replace(/^[a-z]:\\/i, "").split(/\\/)[0].toLowerCase();
    return !!foreground?.visible && (
      foregroundBlob.includes("explorer") ||
      (!!drive && observationBlob.includes(`${drive}:`)) ||
      (folder.length > 1 && observationBlob.includes(folder))
    );
  }

  if (call.tool === "open_app" || call.tool === "open_url" || call.tool === "focus_window") {
    const hints = Array.isArray(call.args?.titleHints) ? call.args.titleHints.map(String) : [];
    return processMatches || (!!foreground?.visible && hints.some((hint) => foregroundBlob.includes(hint.toLowerCase())));
  }

  if (call.tool === "click_uia") {
    const method = String(result.data?.method || "");
    if (method === "point") {
      const x = Number(result.data?.physCx);
      const y = Number(result.data?.physCy);
      return !!obs.cursor && Number.isFinite(x) && Number.isFinite(y) && Math.hypot(obs.cursor.x - x, obs.cursor.y - y) <= 12;
    }
    const beforeHash = String(result.data?.beforeHash || "");
    return !!beforeHash && observationSignature(obs) !== beforeHash;
  }

  if (call.tool === "type_text") {
    const text = String(result.data?.text || call.args?.text || "").toLowerCase();
    const beforeHash = String(result.data?.beforeHash || "");
    return (!!text && observationBlob.includes(text)) || (!!beforeHash && observationSignature(obs) !== beforeHash);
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
      out.push({
        tool: "open_path",
        label: `Recover: open ${drive}`,
        args: { path: drive },
      });
      out.push({
        tool: "wait",
        label: "Wait for Explorer",
        args: { ms: 600 },
      });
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
    // bare drive failed — try shell:MyComputerFolder then click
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
    out.push({
      tool: "observe",
      label: "Re-scan UI",
    });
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

  // Goal-level recovery: folder name still in goal?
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
  logs: ReactStepLog[],
  obs: QuickObservation
): boolean {
  if (!logs.length) return false;
  const anyFail = logs.some((l) => !l.result.ok && l.call.tool !== "observe");
  if (anyFail) return false;
  // At least one open/click succeeded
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
    if (blob.includes(name) || logs.some((l) => l.note === "recovered")) {
      return true;
    }
    // If we opened full path successfully, good enough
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
  logs: ReactStepLog[],
  _obs: QuickObservation
): ToolCall | null {
  const folder = goal.match(
    /\bfolder\s+(?:called|named)\s+["']?([A-Za-z0-9][\w .'-]{0,40})/i
  );
  if (!folder) return null;
  const name = folder[1].trim();
  const already = logs.some(
    (l) =>
      l.call.tool === "click_uia" &&
      String(l.call.args?.query || "")
        .toLowerCase()
        .includes(name.toLowerCase()) &&
      l.result.ok
  );
  if (already) return null;
  // Only if we opened a drive/path already
  const opened = logs.some(
    (l) => l.call.tool === "open_path" && l.result.ok
  );
  if (!opened) return null;
  return {
    tool: "click_uia",
    label: `Open folder “${name}”`,
    args: { query: name, click: true },
  };
}

async function maybeLlmNext(
  opts: ReactOptions,
  goal: string,
  history: ReactStepLog[],
  observation: QuickObservation,
  remaining: ToolCall[]
): Promise<ToolCall | null> {
  if (!opts.planNext) return null;
  try {
    const next = await opts.planNext({
      goal,
      history,
      observation,
      remainingHints: remaining.map((r) => r.label),
    });
    if (next?.tool) {
      logCrewAgent("ReAct", `LLM next: ${next.tool} — ${next.label}`);
      return next;
    }
  } catch (err) {
    logCrewAgent(
      "ReAct",
      `LLM planNext failed: ${err instanceof Error ? err.message : err}`
    );
  }
  return null;
}

function buildSummary(
  goal: string,
  logs: ReactStepLog[],
  ok: boolean
): string {
  const lines = logs
    .filter((l) => l.call.tool !== "wait" && l.call.tool !== "observe")
    .map((l) => {
      const mark = l.result.ok ? "✓" : "✗";
      return `${mark} ${l.call.label}: ${l.result.detail}`;
    });
  if (!lines.length) {
    return ok
      ? `Finished goal: ${goal}`
      : `Could not complete: ${goal}`;
  }
  const dryRun = logs.some(log => log.result.data?.dryRun === true);
  const head = dryRun
    ? "Dry-run complete — targets resolved; no input was sent."
    : ok
      ? `Done — completed ${lines.filter((line) => line.startsWith("✓")).length} action(s).`
      : "Partially finished — check failed steps.";
  return `${head}`;
}

/** Format step logs for chat UI */
export function formatReactAnswer(goal: string, result: ReactResult): string {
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
      return `✓ ${l.call.label}${note}`;
    });
  return (
    `Here's what I did:\n` +
    lines.join("\n") +
    `\n\n${result.summary}`
  ).trim();
}
