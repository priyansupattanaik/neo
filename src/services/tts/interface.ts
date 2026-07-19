import { SettingsStore, DEFAULT_CARTESIA_FEMALE_VOICE_ID } from "../../main/settings";
import { KokoroLocalTTS } from "./kokoro-local";
import { CartesiaTTS } from "./cartesia";

export interface TTSProvider {
  speak(text: string): Promise<void>;
  stop(): void;
}

/** Local SAPI is the default. External speech is used only when explicitly selected. */
export function createTTSProvider(settings: SettingsStore): TTSProvider {
  if (settings.isHipaaMode()) return new KokoroLocalTTS();
  if (settings.get("ttsProvider") === "cartesia") {
    return new CartesiaTTS(
      settings.get("cartesiaApiKey") || process.env.CARTESIA_API_KEY || "",
      settings.get("cartesiaVoiceId") || process.env.CARTESIA_VOICE_ID || DEFAULT_CARTESIA_FEMALE_VOICE_ID,
      settings.get("cartesiaModelId") || process.env.CARTESIA_MODEL_ID || "sonic-3.5"
    );
  }
  return new KokoroLocalTTS();
}