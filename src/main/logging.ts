const SENSITIVE_KEY = /(?:api[_-]?key|authorization|token|secret|password|cookie)/i;
const INLINE_SECRET = /(Bearer\s+)[A-Za-z0-9._~+\/-]+|((?:api[_-]?key|token|secret|password)\s*[:=]\s*)[^\s,;]+|\b(?:nvapi-|gsk_|sk-)[A-Za-z0-9._-]{8,}/gi;

export function redactForLog(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") {
    return value.replace(INLINE_SECRET, (match, bearer, assignment) => bearer ? `${bearer}[REDACTED]` : assignment ? `${assignment}[REDACTED]` : "[REDACTED]");
  }
  if (value instanceof Error) {
    const copy = new Error(String(redactForLog(value.message)));
    copy.name = value.name;
    copy.stack = value.stack ? String(redactForLog(value.stack)) : undefined;
    return copy;
  }
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map(item => redactForLog(item, seen));
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    output[key] = SENSITIVE_KEY.test(key) ? "[REDACTED]" : redactForLog(item, seen);
  }
  return output;
}

function ignoreBrokenPipe(stream: NodeJS.WritableStream | undefined): void {
  if (!stream || typeof stream.on !== "function") return;
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err && err.code === "EPIPE") return;
    throw err;
  });
}

function wrapConsoleMethod<T extends (...args: unknown[]) => void>(fn: T): T {
  return ((...args: unknown[]) => {
    try {
      fn(...args.map(arg => redactForLog(arg)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === "EPIPE") return;
      throw err;
    }
  }) as T;
}

export function installSafeLogging(): void {
  ignoreBrokenPipe(process.stdout);
  ignoreBrokenPipe(process.stderr);
  console.log = wrapConsoleMethod(console.log.bind(console));
  console.warn = wrapConsoleMethod(console.warn.bind(console));
  console.error = wrapConsoleMethod(console.error.bind(console));
}