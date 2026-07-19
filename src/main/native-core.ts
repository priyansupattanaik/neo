import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import { EventEmitter } from "events";
import * as net from "net";
import * as path from "path";
import { randomUUID } from "crypto";

const PIPE_PATH = "\\\\.\\pipe\\neo-wincore-v1";
const PROTOCOL_VERSION = 1;

export interface NativeResponse<T = unknown> {
  protocolVersion: number;
  requestId: string;
  success: boolean;
  result?: T;
  structuredError?: { code: string; message: string };
  elapsedMs: number;
}

export class NativeCoreClient extends EventEmitter {
  private process: ChildProcessWithoutNullStreams | null = null;
  private socket: net.Socket | null = null;
  private buffer = "";
  private stopping = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private pending = new Map<string, { resolve: (value: NativeResponse) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

  constructor(private readonly executable = defaultExecutable()) { super(); }

  async start(): Promise<NativeResponse> {
    this.stopping = false;
    if (!this.process) this.launch();
    await this.connect();
    return this.request("health", {}, 3000);
  }

  async request<T = unknown>(command: string, payload: unknown, timeoutMs = 5000): Promise<NativeResponse<T>> {
    if (!this.socket || this.socket.destroyed) throw new Error("Neo.WinCore is not connected");
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Neo.WinCore command timed out: ${command}`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve: resolve as (value: NativeResponse) => void, reject, timer });
      this.socket!.write(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, requestId, command, payload }) + "\n");
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    try { if (this.socket && !this.socket.destroyed) await this.request("shutdown", {}, 1000); } catch { /* process exit remains the fallback */ }
    this.socket?.destroy();
    this.socket = null;
    if (this.process && !this.process.killed) this.process.kill();
    this.process = null;
    this.rejectPending(new Error("Neo.WinCore stopped"));
  }

  private launch(): void {
    this.process = spawn(this.executable, [], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.process.stderr.on("data", chunk => console.error("[Neo.WinCore]", chunk.toString().trim()));
    this.process.once("error", error => this.emit("error", error));
    this.process.once("exit", code => {
      this.process = null;
      this.socket?.destroy();
      this.socket = null;
      this.rejectPending(new Error(`Neo.WinCore exited (${code})`));
      if (!this.stopping) this.restartTimer = setTimeout(() => { void this.start().catch(error => this.emit("error", error)); }, 500);
    });
  }

  private async connect(attempts = 30): Promise<void> {
    if (this.socket && !this.socket.destroyed) return;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        this.socket = await new Promise<net.Socket>((resolve, reject) => {
          const socket = net.createConnection(PIPE_PATH);
          socket.once("connect", () => resolve(socket));
          socket.once("error", reject);
        });
        this.socket.setEncoding("utf8");
        this.socket.on("data", chunk => this.consume(String(chunk)));
        this.socket.on("error", error => this.emit("error", error));
        return;
      } catch (error) {
        if (attempt === attempts - 1) throw error;
        await new Promise(resolve => setTimeout(resolve, 100));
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
      try { response = JSON.parse(line) as NativeResponse; } catch { this.emit("error", new Error("Neo.WinCore returned malformed JSON")); continue; }
      const pending = this.pending.get(response.requestId);
      if (!pending) continue;
      clearTimeout(pending.timer);
      this.pending.delete(response.requestId);
      pending.resolve(response);
    }
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
  }
}

function defaultExecutable(): string {
  if (process.env.NEO_NATIVE_CORE_PATH) return process.env.NEO_NATIVE_CORE_PATH;
  const electronProcess = process as NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string };
  if (!electronProcess.defaultApp && electronProcess.resourcesPath) {
    return path.join(electronProcess.resourcesPath, "net8.0", "Neo.WinCore.exe");
  }
  return path.resolve(process.cwd(), "native", "Neo.WinCore", "bin", "Debug", "net8.0", "Neo.WinCore.exe");
}

let activeNativeCore: NativeCoreClient | null = null;
export function setActiveNativeCore(client: NativeCoreClient | null): void { activeNativeCore = client; }
export function getActiveNativeCore(): NativeCoreClient | null { return activeNativeCore; }
