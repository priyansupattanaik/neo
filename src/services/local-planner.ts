import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import { existsSync, readFileSync } from "fs";
import * as path from "path";

export type LocalPlannerTool = {
  tool: string;
  label: string;
  args?: Record<string, unknown>;
};

export type LocalPlannerStatus = {
  available: boolean;
  running: boolean;
  reason?: "binary_not_configured" | "binary_not_found" | "model_not_configured" | "model_not_found" | "startup_failed";
  message?: string;
};

const TOOL_NAMES = ["open_path", "open_app", "open_url", "focus_window", "click_uia", "type_text", "hotkey", "wait", "observe", "done"] as const;

/** Persistent, localhost-only llama.cpp planner. It never downloads binaries or models. */
export class LocalPlannerService {
  private child: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<LocalPlannerStatus> | null = null;

  status(): LocalPlannerStatus {
    const { binary, model } = plannerPaths();
    if (!binary) return { available: false, running: false, reason: "binary_not_configured", message: "Set NEO_LLAMA_SERVER to a local llama-server executable." };
    if (!existsSync(binary)) return { available: false, running: false, reason: "binary_not_found", message: `llama-server was not found at ${binary}` };
    if (!model) return { available: false, running: false, reason: "model_not_configured", message: "Set NEO_PLANNER_MODEL to a local GGUF file." };
    if (!existsSync(model)) return { available: false, running: false, reason: "model_not_found", message: `Planner model was not found at ${model}` };
    return { available: true, running: this.child !== null };
  }

  async start(): Promise<LocalPlannerStatus> {
    const current = this.status();
    if (!current.available || current.running) return current;
    if (this.starting) return this.starting;
    this.starting = this.startServer().finally(() => { this.starting = null; });
    return this.starting;
  }

  async plan(params: { goal: string; historyLines: string[]; observation: string }): Promise<LocalPlannerTool | null> {
    const status = await this.start();
    if (!status.available || !status.running) return null;
    const port = plannerPort();
    const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "neo-planner",
        temperature: 0,
        max_tokens: 180,
        messages: [
          { role: "system", content: plannerSystemPrompt() },
          { role: "user", content: `Goal: ${params.goal}\nHistory:\n${params.historyLines.slice(-10).join("\n") || "(none)"}\nCurrent UI:\n${params.observation}\nReturn one next tool.` },
        ],
        chat_template_kwargs: { enable_thinking: false },
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "neo_next_tool",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              required: ["tool", "label", "args"],
              properties: {
                tool: { type: "string", enum: [...TOOL_NAMES] },
                label: { type: "string", minLength: 1, maxLength: 160 },
                args: { type: "object" },
              },
            },
          },
        },
      }),
      signal: AbortSignal.timeout(Number(process.env.NEO_PLANNER_TIMEOUT_MS || 30_000)),
    });
    if (!response.ok) throw new Error(`Local planner HTTP ${response.status}`);
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const text = body.choices?.[0]?.message?.content;
    if (!text) return null;
    const parsed = JSON.parse(text) as LocalPlannerTool;
    return TOOL_NAMES.includes(parsed.tool as typeof TOOL_NAMES[number]) && parsed.label ? parsed : null;
  }

  async answerText(question: string): Promise<string | null> {
    const status = await this.start();
    if (!status.available || !status.running) return null;
    const response = await fetch(`http://127.0.0.1:${plannerPort()}/v1/chat/completions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "neo-planner", temperature: 0, max_tokens: 220,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          { role: "system", content: "Answer the question using only the supplied text. Give the selected answer and a short explanation. If text is incomplete, say you are unsure." },
          { role: "user", content: question.slice(0, 8000) },
        ],
        response_format: { type: "json_schema", json_schema: { name: "neo_text_answer", strict: true, schema: { type: "object", additionalProperties: false, required: ["answer", "explanation"], properties: { answer: { type: "string" }, explanation: { type: "string" } } } } },
      }),
      signal: AbortSignal.timeout(Number(process.env.NEO_PLANNER_TIMEOUT_MS || 30_000)),
    });
    if (!response.ok) throw new Error(`Local text reasoning HTTP ${response.status}`);
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const raw = body.choices?.[0]?.message?.content;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { answer?: unknown; explanation?: unknown };
    if (typeof parsed.answer !== "string" || typeof parsed.explanation !== "string") return null;
    return `${parsed.answer.trim()}${parsed.explanation.trim() ? ` — ${parsed.explanation.trim()}` : ""}`;
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (!child) return;
    child.kill();
  }

  private async startServer(): Promise<LocalPlannerStatus> {
    const status = this.status();
    if (!status.available) return status;
    const { binary, model } = plannerPaths();
    const port = plannerPort();
    const child = spawn(binary!, ["--model", model!, "--alias", "neo-planner", "--host", "127.0.0.1", "--port", String(port), "--ctx-size", String(Number(process.env.NEO_PLANNER_CONTEXT || 4096)), "--threads", String(Number(process.env.NEO_PLANNER_THREADS || 8)), "--sleep-idle-seconds", String(Number(process.env.NEO_PLANNER_IDLE_SECONDS || 300))], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    child.stderr.on("data", chunk => console.debug("[Neo.LocalPlanner]", String(chunk).trim()));
    child.once("exit", () => { if (this.child === child) this.child = null; });
    child.once("error", () => { if (this.child === child) this.child = null; });
    const deadline = Date.now() + Number(process.env.NEO_PLANNER_START_TIMEOUT_MS || 60_000);
    while (Date.now() < deadline && this.child === child) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(1000) });
        if (response.ok) return { available: true, running: true };
      } catch { /* still loading */ }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (this.child === child) child.kill();
    this.child = null;
    return { available: false, running: false, reason: "startup_failed", message: "llama-server did not become healthy before the startup timeout." };
  }
}

function plannerPaths(): { binary?: string; model?: string } {
  const manifestPath = process.env.NEO_LOCAL_MODELS_MANIFEST?.trim() || path.join(process.env.LOCALAPPDATA || "", "Neo", "local-models.json");
  let manifest: { plannerBinary?: unknown; plannerModel?: unknown } = {};
  try {
    if (existsSync(manifestPath) && readFileSync(manifestPath).byteLength <= 64 * 1024) manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch { /* malformed manifests are treated as unconfigured */ }
  const value = (candidate: unknown) => typeof candidate === "string" && candidate.trim() ? candidate.trim() : undefined;
  return { binary: value(process.env.NEO_LLAMA_SERVER) || value(manifest.plannerBinary), model: value(process.env.NEO_PLANNER_MODEL) || value(manifest.plannerModel) };
}

function plannerPort(): number {
  const port = Number(process.env.NEO_PLANNER_PORT || 18081);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("NEO_PLANNER_PORT must be an integer from 1024 to 65535");
  return port;
}

function plannerSystemPrompt(): string {
  return `You are Neo's local Windows desktop planner. Pick exactly one next tool. Prefer deterministic UI Automation by using click_uia for named controls. Prefer open_path for local folders. Never invent coordinates. Use done only when evidence shows the goal is satisfied.`;
}

const sharedPlanner = new LocalPlannerService();
export function localPlanner(): LocalPlannerService { return sharedPlanner; }
export function stopLocalPlanner(): Promise<void> { return sharedPlanner.stop(); }
