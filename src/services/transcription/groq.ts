/**
 * Free-tier-friendly speech-to-text via Groq Whisper
 * (OpenAI-compatible audio transcriptions API).
 * Model: whisper-large-v3-turbo — fast + accurate.
 * https://console.groq.com/docs/speech-to-text
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { TranscriptionProvider } from "./interface";
import { pcmToWav } from "./wav";

export class GroqWhisperProvider implements TranscriptionProvider {
  private apiKey: string;
  private model: string;
  private chunks: Buffer[] = [];
  private partialCb: ((text: string) => void) | null = null;
  private finalCb: ((text: string) => void) | null = null;

  constructor(apiKey: string, model?: string) {
    this.apiKey = (apiKey || "").trim();
    this.model =
      (model || "").trim() ||
      process.env.GROQ_WHISPER_MODEL?.trim() ||
      "whisper-large-v3-turbo";
  }

  async start(): Promise<void> {
    this.chunks = [];
    if (!this.apiKey) {
      throw new Error(
        "GROQ_API_KEY missing — set it in .env for free Whisper transcription"
      );
    }
  }

  sendAudio(chunk: Buffer): void {
    if (chunk?.length) this.chunks.push(chunk);
  }

  async stop(): Promise<string> {
    const pcm = Buffer.concat(this.chunks);
    this.chunks = [];
    if (pcm.length < 1600) return "";

    const wav = pcmToWav(pcm, 16000);
    const tmp = path.join(
      os.tmpdir(),
      `neo-groq-whisper-${Date.now()}.wav`
    );
    fs.writeFileSync(tmp, wav);

    try {
      const form = new FormData();
      // Electron/Node FormData — use Uint8Array (Blob from Buffer can fail)
      const blob = new Blob([new Uint8Array(wav)], { type: "audio/wav" });
      form.append("file", blob, "audio.wav");
      form.append("model", this.model);
      form.append("response_format", "json");
      form.append("language", "en");
      form.append(
        "prompt",
        "Neo desktop assistant. Commands about opening apps, searching, clicking UI, folders, drives."
      );

      const res = await fetch(
        "https://api.groq.com/openai/v1/audio/transcriptions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: form,
        }
      );

      if (!res.ok) {
        const err = await res.text();
        throw new Error(`Groq Whisper ${res.status}: ${err.slice(0, 240)}`);
      }

      const data = (await res.json()) as { text?: string };
      const text = (data.text || "").trim();
      if (text) this.finalCb?.(text);
      console.log(
        `[STT/Groq] model=${this.model} chars=${text.length} “${text.slice(0, 80)}”`
      );
      return text;
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  }

  onPartialTranscript(callback: (text: string) => void): void {
    this.partialCb = callback;
  }

  onFinalTranscript(callback: (text: string) => void): void {
    this.finalCb = callback;
  }
}
