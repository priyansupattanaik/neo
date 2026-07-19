export interface PcmMetrics {
  sampleCount: number;
  durationMs: number;
  peakDbfs: number;
  rmsDbfs: number;
  clippedSamplePercent: number;
}

export function downmixAndResample(channels: readonly Float32Array[], sourceRate: number, targetRate = 16000): Float32Array {
  if (!Number.isFinite(sourceRate) || sourceRate <= 0) throw new Error("sourceRate must be positive");
  if (!Number.isFinite(targetRate) || targetRate <= 0) throw new Error("targetRate must be positive");
  if (channels.length === 0) return new Float32Array();
  const length = Math.min(...channels.map((channel) => channel.length));
  if (length === 0) return new Float32Array();
  const mono = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (const channel of channels) sum += channel[i];
    mono[i] = Math.max(-1, Math.min(1, sum / channels.length));
  }
  if (sourceRate === targetRate) return mono;
  const output = new Float32Array(Math.max(1, Math.round((length * targetRate) / sourceRate)));
  const ratio = sourceRate / targetRate;
  for (let i = 0; i < output.length; i++) {
    const position = Math.min(length - 1, i * ratio);
    const left = Math.floor(position);
    const right = Math.min(length - 1, left + 1);
    output[i] = mono[left] + (mono[right] - mono[left]) * (position - left);
  }
  return output;
}

export function float32ToPcm16(samples: Float32Array): Buffer {
  const pcm = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    pcm.writeInt16LE(sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff), i * 2);
  }
  return pcm;
}

export function measurePcm16(pcm: Buffer, sampleRate = 16000): PcmMetrics {
  if (pcm.length % 2 !== 0) throw new Error("PCM16 byte length must be even");
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error("sampleRate must be positive");
  const sampleCount = pcm.length / 2;
  if (sampleCount === 0) return { sampleCount: 0, durationMs: 0, peakDbfs: -Infinity, rmsDbfs: -Infinity, clippedSamplePercent: 0 };
  let peak = 0;
  let sumSquares = 0;
  let clipped = 0;
  for (let i = 0; i < sampleCount; i++) {
    const raw = pcm.readInt16LE(i * 2);
    const magnitude = Math.abs(raw) / 32768;
    peak = Math.max(peak, magnitude);
    sumSquares += magnitude * magnitude;
    if (raw === -32768 || raw === 32767) clipped++;
  }
  const rms = Math.sqrt(sumSquares / sampleCount);
  const db = (value: number): number => value === 0 ? -Infinity : 20 * Math.log10(value);
  return { sampleCount, durationMs: sampleCount / sampleRate * 1000, peakDbfs: db(peak), rmsDbfs: db(rms), clippedSamplePercent: clipped / sampleCount * 100 };
}

export function segmentPcm16(pcm: Buffer, segmentMs = 60_000, overlapMs = 700, sampleRate = 16_000): Buffer[] {
  if (pcm.length % 2 !== 0) throw new Error("PCM16 byte length must be even");
  if (!Number.isFinite(segmentMs) || !Number.isFinite(overlapMs) || !Number.isFinite(sampleRate) || segmentMs <= 0 || overlapMs < 0 || overlapMs >= segmentMs || sampleRate <= 0) throw new Error("Invalid transcription segmentation settings");
  if (pcm.length === 0) return [];
  const bytesPerMs = sampleRate * 2 / 1000;
  const segmentBytes = Math.max(2, Math.floor(segmentMs * bytesPerMs / 2) * 2);
  const overlapBytes = Math.floor(overlapMs * bytesPerMs / 2) * 2;
  const stride = segmentBytes - overlapBytes;
  const segments: Buffer[] = [];
  for (let start = 0; start < pcm.length; start += stride) {
    segments.push(pcm.subarray(start, Math.min(pcm.length, start + segmentBytes)));
    if (start + segmentBytes >= pcm.length) break;
  }
  return segments;
}

export function mergeTranscriptionSegments(parts: readonly string[]): string {
  let merged = "";
  for (const part of parts) {
    const next = part.trim();
    if (!next) continue;
    if (!merged) { merged = next; continue; }
    const left = merged.split(/\s+/);
    const right = next.split(/\s+/);
    const normalize = (word: string) => word.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    let overlap = 0;
    for (let size = Math.min(16, left.length, right.length); size >= 2; size--) {
      const suffix = left.slice(-size).map(normalize);
      const prefix = right.slice(0, size).map(normalize);
      if (suffix.every((word, index) => word && word === prefix[index])) { overlap = size; break; }
    }
    merged += ` ${right.slice(overlap).join(" ")}`;
  }
  return merged.trim();
}