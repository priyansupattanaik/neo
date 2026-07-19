import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";

export interface SttWorkerResponse<T = unknown> {
  protocolVersion: number;
  requestId: string;
  success: boolean;
  result?: T;
  structuredError?: { code: string; message: string };
  elapsedMs: number;
}

export function validateSttWorkerEnvelope(value: unknown): SttWorkerResponse {
  if (!value || typeof value !== "object") throw new Error("Local STT response must be an object");
  const response = value as Record<string, unknown>;
  if (response.protocolVersion !== 1 || typeof response.requestId !== "string" || typeof response.success !== "boolean") throw new Error("Local STT response envelope is invalid");
  if (!Number.isFinite(response.elapsedMs) || Number(response.elapsedMs) < 0) throw new Error("Local STT response elapsedMs is invalid");
  if (response.success) {
    if (!("result" in response)) throw new Error("Successful Local STT response requires result");
  } else {
    const error = response.structuredError as Record<string, unknown> | undefined;
    if (!error || typeof error.code !== "string" || typeof error.message !== "string") throw new Error("Failed Local STT response requires structuredError");
  }
  return value as SttWorkerResponse;
}
export class LocalSttWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private pending = new Map<string, { resolve: (value: SttWorkerResponse) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

  async start(): Promise<SttWorkerResponse> {
    if (!this.child) {
      const script = workerPath();
      const installedPython = path.join(process.env.LOCALAPPDATA || "", "Neo", "runtime", "stt", "Scripts", "python.exe");
      const python = process.env.NEO_STT_PYTHON?.trim() || (fs.existsSync(installedPython) ? installedPython : "py");
      const args = python.toLowerCase().endsWith("py") ? ["-3.11", script] : [script];
      this.child = spawn(python, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      this.child.stdout.setEncoding("utf8");
      this.child.stdout.on("data", chunk => this.consume(String(chunk)));
      this.child.stderr.on("data", chunk => console.error("[Neo.LocalSTT]", String(chunk).trim()));
      this.child.once("error", error => this.rejectAll(error));
      this.child.once("exit", code => { this.child = null; this.rejectAll(new Error(`Local STT worker exited (${code})`)); });
    }
    return this.request("health", {}, 20_000);
  }

  request<T = unknown>(command: string, payload: unknown, timeoutMs = 60_000): Promise<SttWorkerResponse<T>> {
    if (!this.child) return Promise.reject(new Error("Local STT worker is not running"));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error(`Local STT timed out: ${command}`)); }, timeoutMs);
      this.pending.set(requestId, { resolve: resolve as (value: SttWorkerResponse) => void, reject, timer });
      this.child!.stdin.write(JSON.stringify({ protocolVersion: 1, requestId, command, payload }) + "\n");
    });
  }

  async stop(): Promise<void> {
    if (!this.child) return;
    try { await this.request("shutdown", {}, 1000); } catch { /* kill below */ }
    this.child.kill(); this.child = null; this.rejectAll(new Error("Local STT worker stopped"));
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1);
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { continue; }
      let response: SttWorkerResponse;
      try { response = validateSttWorkerEnvelope(parsed); }
      catch (error) {
        const requestId = parsed && typeof parsed === "object" && typeof (parsed as { requestId?: unknown }).requestId === "string" ? (parsed as { requestId: string }).requestId : "";
        const invalid = this.pending.get(requestId);
        if (invalid) { clearTimeout(invalid.timer); this.pending.delete(requestId); invalid.reject(error instanceof Error ? error : new Error(String(error))); }
        continue;
      }
      const pending = this.pending.get(response.requestId); if (!pending) continue;
      clearTimeout(pending.timer); this.pending.delete(response.requestId); pending.resolve(response);
    }
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
  }
}

const sharedWorker = new LocalSttWorker();
export function localSttWorker(): LocalSttWorker { return sharedWorker; }
export function stopLocalSttWorker(): Promise<void> { return sharedWorker.stop(); }

function workerPath(): string {
  const electronProcess = process as NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string };
  if (!electronProcess.defaultApp && electronProcess.resourcesPath) return path.join(electronProcess.resourcesPath, "worker", "neo_stt_worker.py");
  return path.resolve(process.cwd(), "stt", "worker", "neo_stt_worker.py");
}
