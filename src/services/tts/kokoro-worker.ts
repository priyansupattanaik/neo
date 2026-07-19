import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import { randomUUID } from "crypto";
import * as path from "path";

export interface KokoroResponse<T = unknown> { protocolVersion: number; requestId: string; success: boolean; result?: T; structuredError?: { code: string; message: string }; elapsedMs: number }

export class KokoroWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private pending = new Map<string, { resolve: (value: KokoroResponse) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

  async start(): Promise<KokoroResponse<{ offlineReady: boolean; reason?: string; message?: string }>> {
    if (!this.child) {
      const python = process.env.NEO_KOKORO_PYTHON?.trim() || "py";
      const script = workerPath();
      const args = python.toLowerCase().endsWith("py") ? ["-3.11", script] : [script];
      this.child = spawn(python, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      this.child.stdout.setEncoding("utf8");
      this.child.stdout.on("data", chunk => this.consume(String(chunk)));
      this.child.stderr.on("data", chunk => console.error("[Neo.Kokoro]", String(chunk).trim()));
      this.child.once("error", error => this.rejectAll(error));
      this.child.once("exit", code => { this.child = null; this.rejectAll(new Error(`Kokoro worker exited (${code})`)); });
    }
    return this.request("health", {}, 5000);
  }

  request<T = unknown>(command: string, payload: unknown, timeoutMs = 60_000): Promise<KokoroResponse<T>> {
    if (!this.child) return Promise.reject(new Error("Kokoro worker is not running"));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error(`Kokoro timed out: ${command}`)); }, timeoutMs);
      this.pending.set(requestId, { resolve: resolve as (value: KokoroResponse) => void, reject, timer });
      this.child!.stdin.write(JSON.stringify({ protocolVersion: 1, requestId, command, payload }) + "\n");
    });
  }

  async stop(): Promise<void> { if (!this.child) return; try { await this.request("shutdown", {}, 1000); } catch { /* kill below */ } this.child.kill(); this.child = null; this.rejectAll(new Error("Kokoro worker stopped")); }
  private consume(chunk: string): void { this.buffer += chunk; for (;;) { const newline = this.buffer.indexOf("\n"); if (newline < 0) return; const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1); let response: KokoroResponse; try { response = JSON.parse(line) as KokoroResponse; } catch { continue; } const pending = this.pending.get(response.requestId); if (!pending) continue; clearTimeout(pending.timer); this.pending.delete(response.requestId); pending.resolve(response); } }
  private rejectAll(error: Error): void { for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); } this.pending.clear(); }
}

function workerPath(): string { const electronProcess = process as NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string }; if (!electronProcess.defaultApp && electronProcess.resourcesPath) return path.join(electronProcess.resourcesPath, "kokoro-worker", "neo_kokoro_worker.py"); return path.resolve(process.cwd(), "tts", "kokoro-worker", "neo_kokoro_worker.py"); }
const shared = new KokoroWorker();
export function kokoroWorker(): KokoroWorker { return shared; }
export function stopKokoroWorker(): Promise<void> { return shared.stop(); }
