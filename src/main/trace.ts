import { AsyncLocalStorage } from "async_hooks";
import { randomUUID } from "crypto";

const traces = new AsyncLocalStorage<string>();

export function beginTrace(traceId: string = randomUUID()): string {
  traces.enterWith(traceId);
  return traceId;
}

export function currentTraceId(): string | undefined {
  return traces.getStore();
}

export function traceLog(stage: string, message: string): void {
  console.log(`[Trace/${currentTraceId() || "unscoped"}/${stage}] ${message}`);
}
