import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import { existsSync, readFileSync } from "fs";
import * as path from "path";
import type { GroundedQueryParams, GroundedResponse } from "./nvidia-nim";
import { parseGroundedResponse } from "./nvidia-nim";

export type LocalVlmStatus = {
  available: boolean;
  running: boolean;
  reason?: "binary_not_configured" | "binary_not_found" | "model_not_configured" | "model_not_found" | "mmproj_not_configured" | "mmproj_not_found" | "startup_failed";
  message?: string;
};

/** On-demand, localhost-only llama.cpp VLM. No downloads and no coordinate actions. */
export class LocalVlmService {
  private child: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<LocalVlmStatus> | null = null;

  status(): LocalVlmStatus {
    const { binary, model, mmproj } = vlmPaths();
    if (!binary) return unavailable("binary_not_configured", "Set NEO_LLAMA_SERVER to a local llama-server executable.");
    if (!existsSync(binary)) return unavailable("binary_not_found", `llama-server was not found at ${binary}`);
    if (!model) return unavailable("model_not_configured", "Set NEO_VLM_MODEL to a local multimodal GGUF file.");
    if (!existsSync(model)) return unavailable("model_not_found", `Vision model was not found at ${model}`);
    if (!mmproj) return unavailable("mmproj_not_configured", "Set NEO_VLM_MMPROJ to the projector GGUF paired with the vision model.");
    if (!existsSync(mmproj)) return unavailable("mmproj_not_found", `Vision projector was not found at ${mmproj}`);
    return { available: true, running: this.child !== null };
  }

  async start(): Promise<LocalVlmStatus> {
    const current = this.status();
    if (!current.available || current.running) return current;
    if (this.starting) return this.starting;
    this.starting = this.startServer().finally(() => { this.starting = null; });
    return this.starting;
  }

  async query(params: GroundedQueryParams): Promise<GroundedResponse | null> {
    // Visual fallback is not a reliable aptitude solver. Screen questions must be
    // grounded through UIA/OCR text and the local text reasoner first.
    if (requiresTextGrounding(params.transcript)) return null;
    const status = await this.start();
    if (!status.available || !status.running) return null;
    const imageParts = params.screenshots.map((screenshot, index) => [
      { type: "text", text: `screen ${index}: ${screenshot.imageDimensions.width}x${screenshot.imageDimensions.height}` },
      { type: "image_url", image_url: { url: `data:image/jpeg;base64,${screenshot.data}` } },
    ]).flat();
    const response = await fetch(`http://127.0.0.1:${vlmPort()}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "neo-vlm",
        temperature: 0,
        max_tokens: Number(process.env.NEO_VLM_MAX_TOKENS || 500),
        messages: [
          { role: "user", content: [
            { type: "text", text: `${localVisionPrompt()}\nIntent: ${params.intent || "chat"}\nRequest: ${params.transcript}\nUI Automation catalog:\n${params.uiaCatalog || "(none)"}` },
            ...imageParts,
          ] },
        ],
        chat_template_kwargs: { enable_thinking: false },
        response_format: { type: "json_schema", json_schema: { name: "neo_grounded_response", strict: true, schema: responseSchema() } },
      }),
      signal: AbortSignal.timeout(Number(process.env.NEO_VLM_TIMEOUT_MS || 60_000)),
    });
    if (!response.ok) {
      const details = (await response.text()).replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, "[image]").slice(0, 500);
      throw new Error(`Local VLM HTTP ${response.status}: ${details}`);
    }
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const raw = body.choices?.[0]?.message?.content;
    if (!raw) return null;
    const parsed = parseGroundedResponse(raw, params.screenshots.length);
    // Local VLM coordinates are advisory only. Preserve labels for UIA rebinding,
    // but never expose coordinates to the action stage.
    return sanitizeLocalVlmResponse(parsed, raw);
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (child) child.kill();
  }

  private async startServer(): Promise<LocalVlmStatus> {
    const status = this.status();
    if (!status.available) return status;
    const { binary, model, mmproj } = vlmPaths();
    const args = ["--model", model!, "--mmproj", mmproj!, "--jinja", "--alias", "neo-vlm", "--host", "127.0.0.1", "--port", String(vlmPort()), "--ctx-size", String(Number(process.env.NEO_VLM_CONTEXT || 8192)), "--threads", String(Number(process.env.NEO_VLM_THREADS || 8)), "--sleep-idle-seconds", String(Number(process.env.NEO_VLM_IDLE_SECONDS || 120))];
    const child = spawn(binary!, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    child.stderr.on("data", chunk => console.debug("[Neo.LocalVLM]", String(chunk).trim()));
    child.once("exit", () => { if (this.child === child) this.child = null; });
    child.once("error", () => { if (this.child === child) this.child = null; });
    const deadline = Date.now() + Number(process.env.NEO_VLM_START_TIMEOUT_MS || 90_000);
    while (Date.now() < deadline && this.child === child) {
      try {
        const response = await fetch(`http://127.0.0.1:${vlmPort()}/v1/models`, { signal: AbortSignal.timeout(1000) });
        if (response.ok) return { available: true, running: true };
      } catch { /* model still loading */ }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (this.child === child) child.kill();
    this.child = null;
    return unavailable("startup_failed", "Local VLM did not become healthy before the startup timeout.");
  }
}

export function sanitizeLocalVlmResponse(parsed: GroundedResponse, rawText = parsed.rawText): GroundedResponse {
  return {
    ...parsed,
    action: parsed.action === "click" ? "point" : parsed.action,
    targets: parsed.targets.map(target => ({ ...target, x: 0, y: 0, confidence: 0 })),
    rawText,
  };
}
export function requiresTextGrounding(request: string): boolean {
  return /\b(?:answer|solve|work\s*out|quiz|aptitude|multiple[- ]choice|question(?:\s*(?:number|no\.?|#)\s*\d+)?)\b/i.test(request);
}

function unavailable(reason: NonNullable<LocalVlmStatus["reason"]>, message: string): LocalVlmStatus {
  return { available: false, running: false, reason, message };
}

function vlmPaths(): { binary?: string; model?: string; mmproj?: string } {
  const manifestPath = process.env.NEO_LOCAL_MODELS_MANIFEST?.trim() || path.join(process.env.LOCALAPPDATA || "", "Neo", "local-models.json");
  let manifest: { plannerBinary?: unknown; vlmModel?: unknown; vlmMmproj?: unknown } = {};
  try {
    if (existsSync(manifestPath) && readFileSync(manifestPath).byteLength <= 64 * 1024) manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch { /* malformed manifests are treated as unconfigured */ }
  const value = (candidate: unknown) => typeof candidate === "string" && candidate.trim() ? candidate.trim() : undefined;
  return { binary: value(process.env.NEO_LLAMA_SERVER) || value(manifest.plannerBinary), model: value(process.env.NEO_VLM_MODEL) || value(manifest.vlmModel), mmproj: value(process.env.NEO_VLM_MMPROJ) || value(manifest.vlmMmproj) };
}

function vlmPort(): number {
  const port = Number(process.env.NEO_VLM_PORT || 18082);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("NEO_VLM_PORT must be an integer from 1024 to 65535");
  return port;
}

function localVisionPrompt(): string {
  return `You are Neo's local vision fallback. Answer questions about attached Windows screenshots accurately and briefly. For click/find requests, select only an integer element_id from the supplied UI Automation catalog. Never provide mouse coordinates and never claim an action happened. If no catalog entry matches, return not_found or ambiguous. Return JSON only.`;
}

function responseSchema(): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["reasoning", "status", "action", "answer", "candidates_considered", "element_id", "targets"],
    properties: {
      reasoning: { type: "string" },
      status: { type: "string", enum: ["found", "describe", "ambiguous", "not_found", "chat"] },
      action: { type: "string", enum: ["none", "point"] },
      answer: { type: "string" },
      candidates_considered: { type: "array", items: { type: "string" }, maxItems: 10 },
      element_id: { anyOf: [{ type: "integer", minimum: 0 }, { type: "null" }] },
      targets: { type: "array", maxItems: 0 },
    },
  };
}

const sharedVlm = new LocalVlmService();
export function localVlm(): LocalVlmService { return sharedVlm; }
export function stopLocalVlm(): Promise<void> { return sharedVlm.stop(); }
