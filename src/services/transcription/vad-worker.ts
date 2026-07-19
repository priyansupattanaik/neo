import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";

interface VadResponse<T = unknown> {
  protocolVersion: number;
  requestId: string;
  success: boolean;
  result?: T;
  structuredError?: { code: string; message: string };
  elapsedMs: number;
}

export interface SpeechDetection {
  available: boolean;
  hasSpeech?: boolean;
  speechMs?: number;
  audioMs?: number;
  segments?: number;
  reason?: string;
}

export class VadWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private pending = new Map<string, { resolve: (value: VadResponse) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

  async detect(pcm: Buffer): Promise<SpeechDetection> {
    const health = await this.start();
    if (!health.success || !health.result?.offlineReady) {
      return { available: false, reason: health.result?.reason || health.structuredError?.code || "unavailable" };
    }
    const response = await this.request<{ hasSpeech: boolean; speechMs: number; audioMs: number; segments: number }>("analyze", {
      pcmBase64: pcm.toString("base64"),
      threshold: Number(process.env.NEO_VAD_THRESHOLD || 0.5),
      minSpeechMs: Number(process.env.NEO_VAD_MIN_SPEECH_MS || 180),
    }, 30_000);
    if (!response.success || !response.result) return { available: false, reason: response.structuredError?.code || "analysis_failed" };
    return { available: true, ...response.result };
  }

  async start(): Promise<VadResponse<{ offlineReady: boolean; reason?: string }>> {
    if (!this.child) {
      const installedPython = path.join(process.env.LOCALAPPDATA || "", "Neo", "runtime", "vad", "Scripts", "python.exe");
      const python = process.env.NEO_VAD_PYTHON?.trim() || (fs.existsSync(installedPython) ? installedPython : "py");
      const script = workerPath();
      const args = python.toLowerCase().endsWith("py") ? ["-3.11", script] : [script];
      this.child = spawn(python, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      this.child.stdout.setEncoding("utf8");
      this.child.stdout.on("data", chunk => this.consume(String(chunk)));
      this.child.stderr.on("data", chunk => console.error("[Neo.VAD]", String(chunk).trim()));
      this.child.once("error", error => this.rejectAll(error));
      this.child.once("exit", code => { this.child = null; this.rejectAll(new Error(`VAD worker exited (${code})`)); });
    }
    return this.request("health", {}, 20_000);
  }

  request<T = unknown>(command: string, payload: unknown, timeoutMs = 60_000): Promise<VadResponse<T>> {
    if (!this.child) return Promise.reject(new Error("VAD worker is not running"));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error(`VAD timed out: ${command}`)); }, timeoutMs);
      this.pending.set(requestId, { resolve: resolve as (value: VadResponse) => void, reject, timer });
      this.child!.stdin.write(JSON.stringify({ protocolVersion: 1, requestId, command, payload }) + "\n");
    });
  }

  async stop(): Promise<void> {
    if (!this.child) return;
    try { await this.request("shutdown", {}, 1000); } catch { /* kill below */ }
    this.child.kill();
    this.child = null;
    this.rejectAll(new Error("VAD worker stopped"));
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      let response: VadResponse;
      try { response = JSON.parse(line) as VadResponse; } catch { continue; }
      const pending = this.pending.get(response.requestId);
      if (!pending) continue;
      clearTimeout(pending.timer);
      this.pending.delete(response.requestId);
      pending.resolve(response);
    }
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
  }
}

function workerPath(): string {
  const electronProcess = process as NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string };
  if (!electronProcess.defaultApp && electronProcess.resourcesPath) return path.join(electronProcess.resourcesPath, "silero-worker", "neo_vad_worker.py");
  return path.resolve(process.cwd(), "vad", "silero-worker", "neo_vad_worker.py");
}

const shared = new VadWorker();
export function vadWorker(): VadWorker { return shared; }
export function stopVadWorker(): Promise<void> { return shared.stop(); }
