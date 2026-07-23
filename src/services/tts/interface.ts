/**
 * TTS public API — Cartesia only.
 * No provider registry, no priority list, no fallback chain.
 * If Cartesia fails, the error surfaces to the caller.
 */
import { SettingsStore } from "../../main/settings";
import { CartesiaTTS } from "./cartesia";

export interface TTSProvider {
  speak(text: string): Promise<void>;
  stop(): void;
}

/** Always Cartesia. Throws if the key is missing or the API call fails. */
export function createTTSProvider(settings: SettingsStore): TTSProvider {
  return new CartesiaTTS(
    settings.get("cartesiaApiKey") || process.env.CARTESIA_API_KEY || "",
    settings.get("cartesiaVoiceId") || process.env.CARTESIA_VOICE_ID || "",
    settings.get("cartesiaModelId") || process.env.CARTESIA_MODEL_ID || "sonic-3.5"
  );
}

/** For readiness UI — does not call the network. */
export function ttsReadiness(settings: SettingsStore): {
  cartesia: boolean;
  primary: "cartesia";
} {
  const cartesia = !!(
    settings.get("cartesiaApiKey") ||
    process.env.CARTESIA_API_KEY
  )
    ?.toString()
    .trim();
  return {
    cartesia,
    primary: "cartesia",
  };
}
