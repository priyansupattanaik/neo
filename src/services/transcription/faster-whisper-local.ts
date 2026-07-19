import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { TranscriptionProvider } from "./interface";
import { pcmToWav } from "./wav";
import { localSttWorker } from "./stt-worker";
import { repeatedTranscriptPattern, validateTranscriptResult } from "./stt-validation";

export class FasterWhisperLocalProvider implements TranscriptionProvider {
  private chunks: Buffer[] = [];
  private finalCallback: ((text: string) => void) | null = null;
  async start(): Promise<void> { this.chunks = []; const health = await localSttWorker().start(); if (!health.success) throw new Error(health.structuredError?.message || "Local STT health failed"); }
  sendAudio(chunk: Buffer): void { this.chunks.push(chunk); }
  async stop(): Promise<string> {
    const pcm = Buffer.concat(this.chunks); this.chunks = [];
    if (!pcm.length) return "";
    const wavPath = path.join(os.tmpdir(), `neo-stt-${randomPart()}.wav`);
    fs.writeFileSync(wavPath, pcmToWav(pcm));
    try {
      const response = await localSttWorker().request<unknown>("transcribe", { wavPath, language: process.env.NEO_STT_LANGUAGE || "en", beamSize: Number(process.env.NEO_STT_BEAM_SIZE || 5) }, 180_000);
      if (!response.success) throw new Error(`${response.structuredError?.code || "local_stt_error"}: ${response.structuredError?.message || "transcription failed"}`);
      const { text } = validateTranscriptResult(response.result);
      const repeated = repeatedTranscriptPattern(text);
      if (repeated) throw new Error(`stt_repetition_detected: repeated phrase "${repeated}"`);
      this.finalCallback?.(text);
      return text;
    } finally { try { fs.unlinkSync(wavPath); } catch { /* already gone */ } }
  }
  onPartialTranscript(_callback: (text: string) => void): void { /* batch worker */ }
  onFinalTranscript(callback: (text: string) => void): void { this.finalCallback = callback; }
}

function randomPart(): string { return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }
