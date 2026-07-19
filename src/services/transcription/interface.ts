import { SettingsStore } from "../../main/settings";

export interface TranscriptionProvider {
  /** Start a transcription session (e.g., open websocket) */
  start(): Promise<void>;

  /** Send an audio chunk for transcription */
  sendAudio(chunk: Buffer): void;

  /** Stop the session and get final transcript */
  stop(): Promise<string>;

  /** Register callback for partial/streaming transcripts */
  onPartialTranscript(callback: (text: string) => void): void;

  /** Register callback for final transcript */
  onFinalTranscript(callback: (text: string) => void): void;
}

/**
 * Prefer free/fast providers:
 *  1. groq — Whisper large-v3-turbo (uses GROQ_API_KEY, generous free tier)
 *  2. whisper-local — fully offline whisper.cpp
 *  3. assemblyai / openai — paid cloud
 */
export function createTranscriptionProvider(
  settings: SettingsStore
): TranscriptionProvider {
  if (settings.isHipaaMode()) {
    const { FasterWhisperLocalProvider } = require("./faster-whisper-local");
    return new FasterWhisperLocalProvider();
  }

  const provider = settings.get("transcriptionProvider") as string;

  const groqKey = settings.get("groqApiKey") || process.env.GROQ_API_KEY || "";

  switch (provider) {
    case "faster-whisper-local": {
      const { FasterWhisperLocalProvider } = require("./faster-whisper-local");
      return new FasterWhisperLocalProvider();
    }

    case "groq": {
      const { GroqWhisperProvider } = require("./groq");
      return new GroqWhisperProvider(groqKey);
    }

    case "assemblyai": {
      const { AssemblyAIProvider } = require("./assemblyai");
      return new AssemblyAIProvider(settings.get("assemblyaiApiKey"));
    }

    case "openai": {
      const { OpenAITranscriptionProvider } = require("./openai");
      return new OpenAITranscriptionProvider(settings.get("openaiApiKey"));
    }

    case "whisper-local": {
      const { WhisperLocalProvider } = require("./whisper-local");
      return new WhisperLocalProvider();
    }

    default: {
      const { FasterWhisperLocalProvider } = require("./faster-whisper-local");
      return new FasterWhisperLocalProvider();
    }
  }
}
