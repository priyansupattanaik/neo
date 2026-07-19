import { TranscriptionProvider } from "./interface";
import { pcmToWav } from "./wav";

const POLL_INTERVAL_MS = 1200;
const TRANSCRIPT_TIMEOUT_MS = 90_000;

interface UploadResponse {
  upload_url: string;
}

interface TranscriptResponse {
  id: string;
  status: "queued" | "processing" | "completed" | "error";
  text?: string;
  error?: string;
}

export class AssemblyAIProvider implements TranscriptionProvider {
  private apiKey: string;
  private audioChunks: Buffer[] = [];
  private partialCallback: ((text: string) => void) | null = null;
  private finalCallback: ((text: string) => void) | null = null;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  async start(): Promise<void> {
    if (!this.apiKey) {
      throw new Error("AssemblyAI API key is missing");
    }
    this.audioChunks = [];
  }

  sendAudio(chunk: Buffer): void {
    this.audioChunks.push(chunk);
  }

  async stop(): Promise<string> {
    if (this.audioChunks.length === 0) {
      return "";
    }

    const pcm = Buffer.concat(this.audioChunks);
    this.audioChunks = [];

    const wav = pcmToWav(pcm, 16000);
    const uploadUrl = await this.uploadAudio(wav);
    const transcriptId = await this.createTranscript(uploadUrl);
    const text = await this.pollTranscript(transcriptId);

    this.finalCallback?.(text);
    return text;
  }

  onPartialTranscript(callback: (text: string) => void): void {
    this.partialCallback = callback;
  }

  onFinalTranscript(callback: (text: string) => void): void {
    this.finalCallback = callback;
  }

  private async uploadAudio(audio: Buffer): Promise<string> {
    const response = await fetch("https://api.assemblyai.com/v2/upload", {
      method: "POST",
      headers: {
        Authorization: this.apiKey,
        "Content-Type": "application/octet-stream",
      },
      body: audio,
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`AssemblyAI upload error (${response.status}): ${error}`);
    }

    const data = (await response.json()) as UploadResponse;
    return data.upload_url;
  }

  private async createTranscript(audioUrl: string): Promise<string> {
    const response = await fetch("https://api.assemblyai.com/v2/transcript", {
      method: "POST",
      headers: {
        Authorization: this.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        audio_url: audioUrl,
        speech_models: ["universal-2"],
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`AssemblyAI transcript error (${response.status}): ${error}`);
    }

    const data = (await response.json()) as TranscriptResponse;
    return data.id;
  }

  private async pollTranscript(transcriptId: string): Promise<string> {
    const startedAt = Date.now();

    while (Date.now() - startedAt < TRANSCRIPT_TIMEOUT_MS) {
      const response = await fetch(`https://api.assemblyai.com/v2/transcript/${transcriptId}`, {
        method: "GET",
        headers: {
          Authorization: this.apiKey,
        },
      });

      if (!response.ok) {
        const error = await response.text();
        throw new Error(`AssemblyAI poll error (${response.status}): ${error}`);
      }

      const data = (await response.json()) as TranscriptResponse;

      if (data.status === "completed") {
        return (data.text || "").trim();
      }

      if (data.status === "error") {
        throw new Error(data.error || "AssemblyAI transcription failed");
      }

      this.partialCallback?.("Transcribing...");
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }

    throw new Error("AssemblyAI transcription timed out");
  }
}
