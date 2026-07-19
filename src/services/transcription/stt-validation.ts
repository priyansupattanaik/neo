export interface ValidatedTranscript {
  text: string;
  segments?: Array<{ start: number; end: number; text: string }>;
}

export function validateTranscriptResult(value: unknown): ValidatedTranscript {
  if (!value || typeof value !== "object") throw new Error("STT result must be an object");
  const result = value as Record<string, unknown>;
  if (typeof result.text !== "string") throw new Error("STT result.text must be a string");
  if (result.text.length > 100_000) throw new Error("STT result.text exceeds 100000 characters");
  let segments: ValidatedTranscript["segments"];
  if (result.segments !== undefined) {
    if (!Array.isArray(result.segments) || result.segments.length > 10_000) throw new Error("STT result.segments must be a bounded array");
    segments = result.segments.map((item, index) => {
      if (!item || typeof item !== "object") throw new Error(`STT segment ${index} must be an object`);
      const segment = item as Record<string, unknown>;
      const start = Number(segment.start), end = Number(segment.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || typeof segment.text !== "string") {
        throw new Error(`STT segment ${index} is invalid`);
      }
      return { start, end, text: segment.text };
    });
  }
  return { text: result.text.trim(), segments };
}

export function repeatedTranscriptPattern(text: string): string | null {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
  if (tokens.length < 4) return null;
  for (let span = 1; span <= Math.min(12, Math.floor(tokens.length / 4)); span++) {
    if (tokens.length % span !== 0) continue;
    let repeated = true;
    for (let index = span; index < tokens.length; index++) {
      if (tokens[index] !== tokens[index % span]) { repeated = false; break; }
    }
    if (repeated) return tokens.slice(0, span).join(" ");
  }
  return null;
}
