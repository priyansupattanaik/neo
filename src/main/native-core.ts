/**
 * Neo.WinCore named-pipe client.
 *
 * Priority queue: hotkey/audio/health commands jump ahead of long UIA/memory
 * work so PTT does not time out when the pipe is busy.
 */
import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import { EventEmitter } from "events";
import * as net from "net";
import * as path from "path";
import { randomUUID } from "crypto";

/** Default pipe stem; runtime uses PID-scoped name so multi-instance is safe. */
const PIPE_STEM = "neo-wincore-v1";
const PROTOCOL_VERSION = 1;

/** Exported for tests + run-dev markers */
export function resolvePipeName(pid = process.pid): string {
  const override = (process.env.NEO_NATIVE_PIPE || "").trim();
  if (override && /^[a-zA-Z0-9_-]{4,80}$/.test(override)) return override;
  return `${PIPE_STEM}-${pid}`;
}

export function pipePathFor(name: string): string {
  return `\\\\.\\pipe\\${name}`;
}

/** Lower number = higher priority */
const HIGH_PRIORITY = new Set([
  "health",
  "get_hotkey_state",
  "register_hotkeys",
  "start_audio_capture",
  "stop_audio_capture",
  "stop_playback",
  "get_key_state",
  "get_audio_state",
  "get_tts_state",
  "get_cursor_position",
  "get_foreground_window",
]);

export interface NativeResponse<T = unknown> {
  protocolVersion: number;
  requestId: string;
  success: boolean;
  result?: T;
  structuredError?: { code: string; message: string };
  elapsedMs: number;
}

interface QueueJob {
  priority: number;
  command: string;
  payload: unknown;
  timeoutMs: number;
  resolve: (value: NativeResponse) => void;
  reject: (error: Error) => void;
  enqueuedAt: number;
}

export class NativeCoreClient extends EventEmitter {
  private process: ChildProcessWithoutNullStreams | null = null;
  private socket: net.Socket | null = null;
  private buffer = "";
  private stopping = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private pending = new Map<
    string,
    {
      resolve: (value: NativeResponse) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private queue: QueueJob[] = [];
  private inFlight = 0;
  /** Allow a few concurrent; keep headroom so high-priority can still send. */
  private readonly maxInFlight = 3;
  private pumping = false;
  /** Unique pipe for this Electron process (or NEO_NATIVE_PIPE override). */
  readonly pipeName: string;

  constructor(private readonly executable = defaultExecutable()) {
    super();
    this.pipeName = resolvePipeName();
  }

  async start(): Promise<NativeResponse> {
    this.stopping = false;
    if (!this.process) this.launch();
    await this.connect();
    return this.request("health", {}, 3000);
  }

  /** @param timeoutMs request timeout */
  async request<T = unknown>(
    command: string,
    payload: unknown,
    timeoutMs = 5000
  ): Promise<NativeResponse<T>> {
    if (this.stopping) throw new Error("Neo.WinCore is stopping");
    if (!this.socket || this.socket.destroyed) {
      throw new Error("Neo.WinCore is not connected");
    }

    return new Promise<NativeResponse<T>>((resolve, reject) => {
      const job: QueueJob = {
        priority: priorityFor(command),
        command,
        payload,
        timeoutMs,
        resolve: resolve as (value: NativeResponse) => void,
        reject,
        enqueuedAt: Date.now(),
      };
      this.queue.push(job);
      // Stable priority: lower priority number first, then older
      this.queue.sort(
        (a, b) => a.priority - b.priority || a.enqueuedAt - b.enqueuedAt
      );
      void this.pump();
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    // Reject queued jobs that never left
    for (const job of this.queue) {
      job.reject(new Error("Neo.WinCore stopped"));
    }
    this.queue = [];
    try {
      if (this.socket && !this.socket.destroyed) {
        await this.sendRaw("shutdown", {}, 1000);
      }
    } catch {
      /* process exit remains the fallback */
    }
    this.socket?.destroy();
    this.socket = null;
    if (this.process && !this.process.killed) this.process.kill();
    this.process = null;
    this.rejectPending(new Error("Neo.WinCore stopped"));
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (
        this.queue.length > 0 &&
        this.inFlight < this.maxInFlight &&
        this.socket &&
        !this.socket.destroyed
      ) {
        // High-priority: if any HIGH job exists, only send HIGH when congested
        this.queue.sort(
          (a, b) => a.priority - b.priority || a.enqueuedAt - b.enqueuedAt
        );
        if (this.inFlight > 0 && this.queue[0].priority > 0) {
          // Wait for a slot; don't start more low-priority work if any high is waiting
          const hasHigh = this.queue.some((j) => j.priority === 0);
          if (hasHigh && this.inFlight >= 1) break;
        }
        const job = this.queue.shift()!;
        this.inFlight += 1;
        void this.dispatch(job).finally(() => {
          this.inFlight = Math.max(0, this.inFlight - 1);
          void this.pump();
        });
      }
    } finally {
      this.pumping = false;
    }
  }

  private async dispatch(job: QueueJob): Promise<void> {
    try {
      const response = await this.sendRaw(
        job.command,
        job.payload,
        job.timeoutMs
      );
      job.resolve(response);
    } catch (error) {
      job.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private sendRaw(
    command: string,
    payload: unknown,
    timeoutMs: number
  ): Promise<NativeResponse> {
    if (!this.socket || this.socket.destroyed) {
      return Promise.reject(new Error("Neo.WinCore is not connected"));
    }
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Neo.WinCore command timed out: ${command}`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      try {
        this.socket!.write(
          JSON.stringify({
            protocolVersion: PROTOCOL_VERSION,
            requestId,
            command,
            payload,
          }) + "\n"
        );
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private launch(): void {
    this.process = spawn(this.executable, ["--pipe", this.pipeName], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.process.stderr.on("data", (chunk) =>
      console.error("[Neo.WinCore]", chunk.toString().trim())
    );
    this.process.once("error", (error) => this.emit("error", error));
    this.process.once("exit", (code) => {
      this.process = null;
      this.socket?.destroy();
      this.socket = null;
      this.rejectPending(new Error(`Neo.WinCore exited (${code})`));
      for (const job of this.queue) {
        job.reject(new Error(`Neo.WinCore exited (${code})`));
      }
      this.queue = [];
      this.inFlight = 0;
      if (!this.stopping) {
        this.restartTimer = setTimeout(() => {
          void this.start().catch((error) => this.emit("error", error));
        }, 500);
      }
    });
  }

  private async connect(attempts = 30): Promise<void> {
    if (this.socket && !this.socket.destroyed) return;
    const path = pipePathFor(this.pipeName);
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        this.socket = await new Promise<net.Socket>((resolve, reject) => {
          const socket = net.createConnection(path);
          socket.once("connect", () => resolve(socket));
          socket.once("error", reject);
        });
        this.socket.setEncoding("utf8");
        this.socket.on("data", (chunk) => this.consume(String(chunk)));
        this.socket.on("error", (error) => this.emit("error", error));
        return;
      } catch (error) {
        if (attempt === attempts - 1) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      let response: NativeResponse;
      try {
        response = JSON.parse(line) as NativeResponse;
      } catch {
        this.emit("error", new Error("Neo.WinCore returned malformed JSON"));
        continue;
      }
      const pending = this.pending.get(response.requestId);
      if (!pending) continue;
      clearTimeout(pending.timer);
      this.pending.delete(response.requestId);
      pending.resolve(response);
    }
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

/** Exported for run-dev dist marker + tests */
export function priorityFor(command: string): number {
  return HIGH_PRIORITY.has(command) ? 0 : 1;
}

function defaultExecutable(): string {
  if (process.env.NEO_NATIVE_CORE_PATH) return process.env.NEO_NATIVE_CORE_PATH;
  const electronProcess = process as NodeJS.Process & {
    defaultApp?: boolean;
    resourcesPath?: string;
  };
  if (!electronProcess.defaultApp && electronProcess.resourcesPath) {
    return path.join(
      electronProcess.resourcesPath,
      "net8.0",
      "Neo.WinCore.exe"
    );
  }
  return path.resolve(
    process.cwd(),
    "native",
    "Neo.WinCore",
    "bin",
    "Debug",
    "net8.0",
    "Neo.WinCore.exe"
  );
}

let activeNativeCore: NativeCoreClient | null = null;
export function setActiveNativeCore(client: NativeCoreClient | null): void {
  activeNativeCore = client;
}
export function getActiveNativeCore(): NativeCoreClient | null {
  return activeNativeCore;
}
