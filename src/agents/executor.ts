/**
 * Linear multi-step executor — thin wrapper over tools.ts.
 * Default path is ReAct (react.ts); this remains for NEO_REACT=false.
 *
 * ponytail: no observe/verify loop — ceiling is blind step-through.
 * Upgrade path: keep NEO_REACT=true (default) and delete this file when
 * the flag is unused for a release.
 */
import { PlanStep } from "./planner";
import {
  AgentContext,
  createAgentContext,
  executeTool,
  planStepsToTools,
  ToolCall,
} from "./tools";
import { logCrewAgent } from "./crew";

export interface StepResult {
  step: PlanStep;
  ok: boolean;
  detail: string;
}

export async function executePlan(
  steps: PlanStep[],
  opts?: {
    onStep?: (step: PlanStep, index: number, total: number) => void;
    autoClick?: boolean;
  }
): Promise<{ results: StepResult[]; summary: string }> {
  const results: StepResult[] = [];
  const ctx = createAgentContext(opts?.autoClick !== false);

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    opts?.onStep?.(step, i, steps.length);
    logCrewAgent(
      "Executor",
      `step ${i + 1}/${steps.length}: ${step.op} — ${step.label}`
    );

    const tools = planStepsToTools([step]);
    if (tools.length === 0) {
      results.push({ step, ok: true, detail: `skipped op ${step.op}` });
      continue;
    }

    let ok = true;
    let detail = "";

    for (const call of tools) {
      const r = await executeTool(call, ctx);
      detail = r.detail;
      if (r.ok) continue;

      const recovered = await tryRecoverTool(call, ctx);
      if (recovered) {
        detail = recovered;
        logCrewAgent("Executor", `recovered: ${recovered}`);
        continue;
      }

      ok = false;
      logCrewAgent("Executor", `FAIL: ${detail}`);
      break;
    }

    if (ok) {
      results.push({ step, ok: true, detail });
      logCrewAgent("Executor", `ok: ${detail}`);
    } else {
      results.push({ step, ok: false, detail });
      if (step.op === "open" && !step.arg) break;
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  const summary =
    okCount === results.length
      ? `Done — completed ${okCount} step(s).`
      : `Finished ${okCount}/${results.length} step(s). Check: ${results
          .filter((r) => !r.ok)
          .map((r) => r.step.label)
          .join("; ")}`;

  return { results, summary };
}

/** Minimal recovery using the same tools (drive → folder, click retry). */
async function tryRecoverTool(
  call: ToolCall,
  ctx: AgentContext
): Promise<string | null> {
  try {
    if (call.tool === "open_path") {
      const pathArg = String(call.args?.path || "");
      const m = pathArg.match(/^([a-z]:\\)(.+)$/i);
      if (m && m[2] && !m[2].includes("\\")) {
        const drive = m[1];
        const folder = m[2];
        logCrewAgent(
          "Executor",
          `recover open: ${pathArg} → ${drive} + click “${folder}”`
        );
        const open = await executeTool(
          {
            tool: "open_path",
            label: `Open ${drive}`,
            args: { path: drive },
          },
          ctx
        );
        if (!open.ok) return null;
        await executeTool(
          {
            tool: "wait",
            label: "Wait",
            args: { ms: 500 },
          },
          ctx
        );
        await executeTool(
          {
            tool: "focus_window",
            label: "Focus Explorer",
            args: {
              process: "explorer",
              titleHints: ["file explorer", "explorer", drive.replace("\\", "")],
            },
          },
          ctx
        );
        const click = await executeTool(
          {
            tool: "click_uia",
            label: `Open folder “${folder}”`,
            args: { query: folder, click: true, timeoutMs: 6000 },
          },
          ctx
        );
        if (click.ok) return `opened ${drive} then ${click.detail}`;
        return `opened ${drive} (folder “${folder}” not found in UI yet)`;
      }
      const retry = await executeTool(call, ctx);
      return retry.ok ? retry.detail : null;
    }

    if (call.tool === "click_uia") {
      const retry = await executeTool(
        {
          ...call,
          args: { ...call.args, timeoutMs: 9000 },
        },
        ctx
      );
      return retry.ok ? retry.detail : null;
    }
  } catch (err) {
    logCrewAgent(
      "Executor",
      `recover failed: ${err instanceof Error ? err.message : err}`
    );
  }
  return null;
}
