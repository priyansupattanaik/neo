import { ipcMain, BrowserWindow, app } from "electron";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { SettingsStore } from "./settings";
import { getActiveNativeCore } from "./native-core";
import { beginTrace, traceLog } from "./trace";
import { CompanionManager } from "./companion";
import { createTranscriptionProvider } from "../services/transcription/interface";
import { FasterWhisperLocalProvider } from "../services/transcription/faster-whisper-local";
import { TextInjector } from "./text-injector";
import { AudioDiagnosticMeta, AudioDiagnostics } from "./audio-diagnostics";
import { neoConfig } from "../config/neo-config";
import { waveToPcm16Mono, waveToPcm16Native } from "../services/transcription/wav-processing";
import { SpeechDetection, vadWorker } from "../services/transcription/vad-worker";
import { mergeTranscriptionSegments, segmentPcm16 } from "../services/transcription/audio-processing";
import { updateVerificationState } from "./verification-state";

/**
 * Coordinates push-to-talk audio capture between renderer and main.
 *
 * Expects 16-bit signed little-endian mono PCM at 16 kHz from the renderer.
 */
export class AudioCapture {
  private settings: SettingsStore;
  private companion: CompanionManager | null = null;
  private textInjector = new TextInjector();
  private diagnostics: AudioDiagnostics;
  private micTest: { rawPcm: Buffer; rawSampleRate: number; rawChannels: number; processedPcm: Buffer } | null = null;

  constructor(settings: SettingsStore) {
    this.settings = settings;
    const config = neoConfig().diagnostics;
    this.diagnostics = new AudioDiagnostics(
      path.join(app.getPath("userData"), "diagnostics"),
      config.audioEnabled,
      config.retentionDays
    );
    this.diagnostics.cleanup();
    this.setupIPC();
  }

  diagnosticsStatus() { return this.diagnostics.status(); }
  clearDiagnostics() { return { removed: this.diagnostics.clearAll() }; }
  async listDiagnosticDevices() {
    const native = getActiveNativeCore();
    if (!native) throw new Error("Native core is unavailable");
    const response = await native.request("list_audio_devices", {}, 3000);
    if (!response.success) throw new Error(response.structuredError?.message || "Could not list microphones");
    return response.result;
  }

  async startDiagnosticMicTest(deviceId?: string) {
    const native = getActiveNativeCore();
    if (!native) throw new Error("Native core is unavailable");
    this.micTest = null;
    const response = await native.request("start_audio_capture", { deviceId: deviceId || undefined, maxDurationMs: 15_000 }, 7000);
    if (!response.success) throw new Error(response.structuredError?.message || "Microphone test could not start");
    return response.result;
  }

  async stopDiagnosticMicTest() {
    const native = getActiveNativeCore();
    if (!native) throw new Error("Native core is unavailable");
    const response = await native.request<{ path: string; deviceId: string; nativeSampleRate: number; nativeChannelCount: number; durationMs: number; packets: number; silentPackets: number }>("stop_audio_capture", {}, 7000);
    if (!response.success || !response.result?.path) throw new Error(response.structuredError?.message || "Microphone test could not stop");
    const wavPath = path.resolve(response.result.path);
    if (path.dirname(wavPath) !== path.resolve(os.tmpdir()) || !/^neo-raw-[a-f0-9]+\.wav$/i.test(path.basename(wavPath))) throw new Error("Microphone test returned an invalid path");
    try {
      const rawWav = fs.readFileSync(wavPath);
      const raw = waveToPcm16Native(rawWav);
      const decoded = waveToPcm16Mono(rawWav);
      const detection = await this.detectSpeech(decoded.pcm);
      const started = Date.now();
      let transcript = "";
      let sttError = "";
      if (!(detection.available && !detection.hasSpeech)) {
        try { transcript = await this.transcribe(decoded.pcm, true); }
        catch (error) { sttError = error instanceof Error ? error.message : String(error); }
      }
      this.micTest = {
        rawPcm: raw.pcm,
        rawSampleRate: raw.metadata.sampleRate,
        rawChannels: raw.metadata.channelCount,
        processedPcm: decoded.pcm,
      };
      return { deviceId: response.result.deviceId, nativeSampleRate: response.result.nativeSampleRate, nativeChannelCount: response.result.nativeChannelCount, outputSampleRate: 16000, durationMs: decoded.metadata.durationMs, peak: computePcmPeak(decoded.pcm), rms: computePcmRms(decoded.pcm), clippedPercent: clippedPcmPercent(decoded.pcm), vad: detection, transcript, sttLatencyMs: Date.now() - started, model: neoConfig().localAudio.sttModel, sttError, rawPlaybackReady: true, processedPlaybackReady: true };
    } finally { try { fs.unlinkSync(wavPath); } catch { /* already removed */ } }
  }

  async playDiagnosticMicTest(kind: "raw" | "processed") {
    const native = getActiveNativeCore();
    if (!native || !this.micTest) throw new Error("Record a microphone test first");
    const response = kind === "raw"
      ? await native.request("play_pcm", {
          pcmBase64: this.micTest.rawPcm.toString("base64"),
          sampleRate: this.micTest.rawSampleRate,
          channels: this.micTest.rawChannels,
        }, 5000)
      : await native.request("play_pcm", { pcmBase64: this.micTest.processedPcm.toString("base64"), sampleRate: 16000, channels: 1 }, 5000);
    if (!response.success) throw new Error(response.structuredError?.message || `Could not play ${kind} microphone test`);
    return response.result;
  }

  async stopDiagnosticPlayback() {
    return (await getActiveNativeCore()?.request("stop_playback", {}, 2000))?.result || { stopped: false };
  }
  setCompanion(companion: CompanionManager): void {
    this.companion = companion;
  }

  async processNativeCapture(wavPath: string, dictation = false, captureMeta: AudioDiagnosticMeta = {}): Promise<{ transcript?: string; response?: string; error?: string }> {
    const resolved = path.resolve(wavPath);
    const tempRoot = path.resolve(os.tmpdir());
    if (path.dirname(resolved) !== tempRoot || !/^neo-raw-[a-f0-9]+\.wav$/i.test(path.basename(resolved))) {
      return { error: "Native capture returned an invalid temporary path" };
    }
    let diagnostic: ReturnType<AudioDiagnostics["begin"]> = null;
    try {
      beginTrace(captureMeta.traceId);
      traceLog("audio", dictation ? "native dictation processing" : "native voice processing");
      const rawWav = fs.readFileSync(resolved);
      const decoded = waveToPcm16Mono(rawWav);
      const pcm = decoded.pcm;
      updateVerificationState({ traceId: captureMeta.traceId || null, selectedMicrophone: captureMeta.sourceDeviceName || captureMeta.sourceDeviceId || "default", rawDurationMs: decoded.metadata.durationMs, processedDurationMs: pcm.length / 32, sttModel: neoConfig().localAudio.sttModel });
      if (this.diagnostics.status().enabled && captureMeta.sourceDeviceId && !captureMeta.sourceDeviceName) {
        try {
          const devices = await getActiveNativeCore()?.request<{ devices: Array<{ id: string; name: string }> }>("list_audio_devices", {}, 2000);
          captureMeta.sourceDeviceName = devices?.result?.devices.find(device => device.id === captureMeta.sourceDeviceId)?.name;
        } catch { /* diagnostic enrichment is non-fatal */ }
      }
      diagnostic = this.diagnostics.begin(pcm, {
        ...captureMeta,
        durationMs: decoded.metadata.durationMs,
        sourceSampleRate: decoded.metadata.sampleRate,
        sourceChannelCount: decoded.metadata.channelCount,
        nativeFormatTag: decoded.metadata.effectiveFormatTag,
        nativeBitsPerSample: decoded.metadata.bitsPerSample,
        preRollMs: neoConfig().localAudio.sttPreRollMs,
        postRollMs: neoConfig().localAudio.sttPostRollMs,
      }, rawWav);
      if (pcm.length < 1600) return { error: "Recording too short. Speak for at least half a second." };
      const rms = computePcmRms(pcm);
      if (rms < 0.008) console.warn("[Neo] Very low native mic RMS; continuing to transcription");
      const detection = await this.detectSpeech(pcm);
      updateVerificationState({ vadState: detection.available ? (detection.hasSpeech ? "speech" : "silence") : "unavailable" });
      diagnostic?.updateVad(detection);
      // Soft VAD: false negatives must not kill voice — STT is the authority
      this.broadcastStage("transcribing", dictation ? "Dictating…" : "Transcribing your voice…");
      const sttStartedAt = Date.now();
      const transcript = await this.transcribe(pcm, dictation);
      updateVerificationState({ transcript, sttLatencyMs: Date.now() - sttStartedAt });
      if (!transcript.trim()) return { error: "No speech detected" };
      diagnostic?.finish({ transcript, provider: String(this.settings.get("transcriptionProvider")) });
      if (dictation) {
        await this.textInjector.inject(transcript);
        this.broadcastStage("done", "");
        return { transcript };
      }
      this.notifyChat("voice:transcript", transcript);
      if (!this.companion) return { transcript, error: "Companion not ready" };
      this.broadcastStage("querying", "Thinking about your screen…");
      const response = await this.companion.processQuery(transcript);
      return { transcript, response };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      diagnostic?.finish({ error: message, provider: String(this.settings.get("transcriptionProvider")) });
      this.broadcastStage("error", message.slice(0, 80));
      return { error: message };
    } finally {
      try { fs.unlinkSync(resolved); } catch { /* already removed or unavailable */ }
    }
  }
  private async detectSpeech(pcm: Buffer): Promise<SpeechDetection> {
    if (!neoConfig().localAudio.vadEnabled) return { available: false, reason: "disabled" };
    try {
      traceLog("vad", "analyzing speech");
      const detection = await vadWorker().detect(pcm);
      if (!detection.available) console.warn(`[Neo] Silero VAD unavailable (${detection.reason || "unknown"}); continuing to STT`);
      return detection;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[Neo] Silero VAD failed; continuing to STT: ${reason}`);
      return { available: false, reason };
    }
  }
  private setupIPC(): void {
    ipcMain.handle(
      "audio:recording-complete",
      async (
        _event,
        audioData: ArrayBuffer,
        meta?: { rms?: number; durationMs?: number; sourceSampleRate?: number; sourceChannelCount?: number; sourceDeviceId?: string; sourceDeviceName?: string }
      ) => {
        let diagnostic: ReturnType<AudioDiagnostics["begin"]> = null;
        try {
          const traceId = beginTrace();
          traceLog("audio", "renderer compatibility voice processing");
          const pcm = Buffer.from(audioData);
          diagnostic = this.diagnostics.begin(pcm, { ...meta, traceId, preRollMs: neoConfig().localAudio.sttPreRollMs, postRollMs: neoConfig().localAudio.sttPostRollMs });
          const durationMs =
            meta?.durationMs ??
            Math.round((pcm.length / 2 / 16000) * 1000);
          const rms = meta?.rms ?? computePcmRms(pcm);

          if (pcm.length < 1600) {
            // < ~50ms of audio
            this.broadcastStage("error", "Recording too short — hold longer");
            return { error: "Recording too short. Speak for at least half a second." };
          }

          // RMS is diagnostic-only. Quiet speech must reach STT; a verified VAD
          // may classify speech later, but amplitude alone must never reject it.
          if (rms < 0.008) {
            console.warn("[Neo] Very low mic RMS; continuing to transcription");
          }

          const detection = await this.detectSpeech(pcm);
          updateVerificationState({ vadState: detection.available ? (detection.hasSpeech ? "speech" : "silence") : "unavailable" });
          diagnostic?.updateVad(detection);
          // Soft VAD: continue to STT even if Silero reports silence (false negatives)

          this.broadcastStage("transcribing", "Transcribing your voice…");
          const transcript = await this.transcribe(pcm);

          if (!transcript || !transcript.trim()) {
            this.broadcastStage("error", "No speech detected");
            return {
              error:
                "No speech detected in the recording. Try again closer to the mic, or switch transcription provider in Settings.",
            };
          }

          this.notifyChat("voice:transcript", transcript);
          this.broadcastStage("querying", "Thinking about your screen…");

          if (!this.companion) {
            return { transcript, error: "Companion not ready" };
          }

          const response = await this.companion.processQuery(transcript);
          diagnostic?.finish({ transcript, provider: String(this.settings.get("transcriptionProvider")) });
          return { transcript, response };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          diagnostic?.finish({ error: msg, provider: String(this.settings.get("transcriptionProvider")) });
          console.error("[Neo] Voice pipeline error:", msg);
          this.broadcastStage("error", msg.slice(0, 80));
          return { error: msg };
        }
      }
    );

    ipcMain.handle(
      "audio:dictation-complete",
      async (_event, audioData: ArrayBuffer) => {
        try {
          this.broadcastStage("transcribing", "Dictating…");
          beginTrace();
          traceLog("audio", "renderer compatibility dictation processing");
          const pcm = Buffer.from(audioData);
          const detection = await this.detectSpeech(pcm);
          updateVerificationState({ vadState: detection.available ? (detection.hasSpeech ? "speech" : "silence") : "unavailable" });
          // Soft VAD — STT decides if speech is present
          const transcript = await this.transcribe(pcm, true);
          if (!transcript || !transcript.trim()) {
            return { error: "No speech detected" };
          }

          await this.textInjector.inject(transcript);
          this.broadcastStage("done", "");
          return { transcript };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[Neo] Dictation pipeline error:", msg);
          return { error: msg };
        }
      }
    );

    // Live mic level / frequency bands from renderer → buddy cursor + overlay
    ipcMain.on(
      "audio:level",
      (
        _event,
        level: number | { rms: number; bands?: number[] }
      ) => {
        const rms = typeof level === "number" ? level : Number(level.rms || 0);
        updateVerificationState({ waveformLevel: Math.max(0, Math.min(1, rms)) });
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) {
            win.webContents.send("audio:level", level);
          }
        }
      }
    );
  }

  private async transcribe(
    pcmBuffer: Buffer,
    forceLocal = false
  ): Promise<string> {
    const segments = segmentPcm16(pcmBuffer);
    const order = forceLocal
      ? (["faster-whisper-local"] as const)
      : this.sttFallbackOrder();
    traceLog("stt", `providers=${order.join("→")} segments=${segments.length}`);

    const transcripts: string[] = [];
    for (const segment of segments) {
      transcripts.push(await this.transcribeSegmentWithFallback(segment, order));
    }
    return mergeTranscriptionSegments(transcripts);
  }

  /** Preferred STT first, then free/local fallbacks so voice never dies on one 401. */
  private sttFallbackOrder(): string[] {
    const primary = String(this.settings.get("transcriptionProvider") || "groq");
    const groqKey = (this.settings.get("groqApiKey") || process.env.GROQ_API_KEY || "").trim();
    const order: string[] = [primary];
    if (primary !== "groq" && groqKey) order.push("groq");
    if (primary !== "faster-whisper-local") order.push("faster-whisper-local");
    if (primary !== "whisper-local") order.push("whisper-local");
    return [...new Set(order)];
  }

  private makeSttProvider(name: string): ReturnType<typeof createTranscriptionProvider> {
    if (name === "faster-whisper-local") return new FasterWhisperLocalProvider();
    if (name === "whisper-local") {
      const { WhisperLocalProvider } = require("../services/transcription/whisper-local");
      return new WhisperLocalProvider();
    }
    if (name === "groq") {
      const { GroqWhisperProvider } = require("../services/transcription/groq");
      return new GroqWhisperProvider(
        this.settings.get("groqApiKey") || process.env.GROQ_API_KEY || ""
      );
    }
    if (name === "assemblyai") {
      const { AssemblyAIProvider } = require("../services/transcription/assemblyai");
      return new AssemblyAIProvider(this.settings.get("assemblyaiApiKey"));
    }
    if (name === "openai") {
      const { OpenAITranscriptionProvider } = require("../services/transcription/openai");
      return new OpenAITranscriptionProvider(this.settings.get("openaiApiKey"));
    }
    return createTranscriptionProvider(this.settings);
  }

  private async transcribeSegmentWithFallback(
    segment: Buffer,
    order: readonly string[]
  ): Promise<string> {
    let lastError: unknown;
    for (const name of order) {
      try {
        const provider = this.makeSttProvider(name);
        await provider.start();
        provider.sendAudio(segment);
        return await provider.stop();
      } catch (error) {
        lastError = error;
        console.warn(
          `[Neo] STT ${name} failed; trying next fallback:`,
          error instanceof Error ? error.message : error
        );
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(String(lastError || "All STT providers failed"));
  }

  private notifyChat(channel: string, data: unknown): void {
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, data);
      }
    });
  }

  private broadcastStage(stage: string, label: string): void {
    updateVerificationState({ stage, error: stage === "error" ? label : null });
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send("companion:stage", { stage, label });
      }
    });
  }
}

/** RMS of Int16 LE mono PCM, normalized 0..1 */
export function computePcmRms(pcm: Buffer): number {
  if (pcm.length < 2) return 0;
  const samples = Math.floor(pcm.length / 2);
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const s = pcm.readInt16LE(i * 2) / 32768;
    sum += s * s;
  }
  return Math.sqrt(sum / samples);
}
function computePcmPeak(pcm: Buffer): number {
  let peak = 0;
  for (let offset = 0; offset + 1 < pcm.length; offset += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(offset)) / 32768);
  return peak;
}

function clippedPcmPercent(pcm: Buffer): number {
  const samples = Math.floor(pcm.length / 2);
  if (!samples) return 0;
  let clipped = 0;
  for (let offset = 0; offset + 1 < pcm.length; offset += 2) if (Math.abs(pcm.readInt16LE(offset)) >= 32760) clipped++;
  return clipped * 100 / samples;
}
