import * as fs from "fs";
import * as path from "path";
import { randomUUID } from "crypto";
import { pcmToWav } from "../services/transcription/wav";
import { measurePcm16 } from "../services/transcription/audio-processing";

export interface AudioDiagnosticMeta { traceId?: string; durationMs?: number; sourceSampleRate?: number; sourceChannelCount?: number; sourceDeviceId?: string; sourceDeviceName?: string; nativeFormatTag?: number; nativeBitsPerSample?: number; packets?: number; silentPackets?: number; droppedFrames?: number; preRollMs?: number; postRollMs?: number; }

export class AudioDiagnostics {
  constructor(private readonly root: string, private readonly enabled: boolean, private readonly retentionDays: number) {}
  begin(pcm: Buffer, meta: AudioDiagnosticMeta = {}, rawDeviceWav?: Buffer): AudioDiagnosticTrace | null {
    if (!this.enabled) return null;
    const traceId = meta.traceId || randomUUID();
    const directory = path.join(this.root, traceId);
    fs.mkdirSync(directory, { recursive: true });
    const metrics = measurePcm16(pcm);
    fs.writeFileSync(path.join(directory, "processed-16k.wav"), pcmToWav(pcm));
    if (rawDeviceWav) fs.writeFileSync(path.join(directory, "raw-device.wav"), rawDeviceWav);
    writeJson(path.join(directory, "audio-metadata.json"), {
      traceId, deviceId: meta.sourceDeviceId ?? "unavailable-renderer-capture", deviceName: meta.sourceDeviceName ?? "unavailable-renderer-capture",
      endpointRole: "communications", nativeSampleRate: meta.sourceSampleRate ?? null, nativeChannelCount: meta.sourceChannelCount ?? null,
      nativeSampleFormat: meta.nativeFormatTag == null ? null : { formatTag: meta.nativeFormatTag, bitsPerSample: meta.nativeBitsPerSample ?? null },
      outputSampleRate: 16000, outputChannelCount: 1, rendererReportedDurationMs: meta.durationMs ?? null,
      declaredWavDurationMs: meta.durationMs ?? metrics.durationMs, actualSampleDerivedDurationMs: metrics.durationMs,
      firstSampleDelayMs: null, preRollDurationMs: meta.preRollMs ?? 0, postRollDurationMs: meta.postRollMs ?? 0,
      peakDbfs: metrics.peakDbfs, rmsDbfs: metrics.rmsDbfs, clippedSamplePercentage: metrics.clippedSamplePercent,
      speechPercentage: null, vadSegments: [], droppedAudioFrameCount: meta.droppedFrames ?? 0,
      capturedPacketCount: meta.packets ?? null, silentPacketCount: meta.silentPackets ?? null,
      resamplerUsed: meta.sourceSampleRate === 16000 ? "none" : "linear-interpolation", wavByteLength: pcm.length + 44,
      rawDeviceSaved: !!rawDeviceWav,
      limitation: rawDeviceWav ? null : "Raw device audio is unavailable in the renderer compatibility path."
    });
    return new AudioDiagnosticTrace(traceId, directory);
  }
  status(): { enabled: boolean; retentionDays: number; traceCount: number } {
    const traceCount = fs.existsSync(this.root) ? fs.readdirSync(this.root, { withFileTypes: true }).filter(entry => entry.isDirectory()).length : 0;
    return { enabled: this.enabled, retentionDays: this.retentionDays, traceCount };
  }
  clearAll(): number {
    if (!fs.existsSync(this.root)) return 0;
    let removed = 0;
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      const target = path.join(this.root, entry.name);
      fs.rmSync(target, { recursive: true, force: true });
      removed++;
    }
    return removed;
  }  cleanup(now = Date.now()): number {
    if (!this.enabled || !fs.existsSync(this.root)) return 0;
    const cutoff = now - Math.max(0, this.retentionDays) * 86_400_000;
    let removed = 0;
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const target = path.join(this.root, entry.name);
      if (fs.statSync(target).mtimeMs < cutoff) { fs.rmSync(target, { recursive: true, force: true }); removed++; }
    }
    return removed;
  }
}

export class AudioDiagnosticTrace {
  private readonly startedAt = Date.now();
  constructor(readonly traceId: string, readonly directory: string) {}
  updateVad(result: { available: boolean; hasSpeech?: boolean; speechMs?: number; audioMs?: number; segments?: number; reason?: string }): void {
    const file = path.join(this.directory, "audio-metadata.json");
    const metadata = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    metadata.vadAvailable = result.available;
    metadata.vadReason = result.reason ?? null;
    metadata.vadSegments = result.segments ?? 0;
    metadata.speechPercentage = result.available && result.audioMs ? Math.round(((result.speechMs ?? 0) / result.audioMs) * 10000) / 100 : null;
    writeJson(file, metadata);
  }
  finish(result: { transcript?: string; error?: string; provider?: string }): void {
    writeJson(path.join(this.directory, "transcription-result.json"), { traceId: this.traceId, transcript: result.transcript ?? null, error: result.error ?? null, provider: result.provider ?? null });
    writeJson(path.join(this.directory, "timing.json"), { traceId: this.traceId, pipelineElapsedMs: Date.now() - this.startedAt });
  }
}
function writeJson(file: string, value: unknown): void { fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8"); }
