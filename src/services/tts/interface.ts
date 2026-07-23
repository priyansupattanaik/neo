import {
  SettingsStore,
  DEFAULT_CARTESIA_FEMALE_VOICE_ID,
} from "../../main/settings";
import { KokoroLocalTTS } from "./kokoro-local";
import { CartesiaTTS } from "./cartesia";
import { FishAudioTTS } from "./fish-audio";
import { NativeSapiTTS } from "./native-sapi";
import { LocalTTS } from "./local";

export interface TTSProvider {
  speak(text: string): Promise<void>;
  stop(): void;
}

class ChainedTTS implements TTSProvider {
  private active: TTSProvider | null = null;

  constructor(private readonly providers: TTSProvider[]) {}

  async speak(text: string): Promise<void> {
    this.stop();
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean) return;

    let lastError: unknown;
    for (const provider of this.providers) {
      try {
        this.active = provider;
        await provider.speak(clean);
        return;
      } catch (error) {
        lastError = error;
        try {
          provider.stop();
        } catch {
          /* ignore */
        }
        this.active = null;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(String(lastError || "All TTS providers failed"));
  }

  stop(): void {
    for (const provider of this.providers) {
      try {
        provider.stop();
      } catch {
        /* ignore */
      }
    }
    this.active = null;
  }
}

/**
 * Voice chain priority:
 *  1. Fish Audio when FISH_API_KEY is set (preferred free/cloud voice)
 *  2. Cartesia only if TTS_PROVIDER=cartesia and key set
 *  3. Kokoro → native SAPI → PowerShell SAPI
 */
export function createTTSProvider(settings: SettingsStore): TTSProvider {
  const chain: TTSProvider[] = [];
  const provider = String(settings.get("ttsProvider") || "local").toLowerCase();

  if (!settings.isHipaaMode()) {
    const fishKey = (
      settings.get("fishAudioApiKey") ||
      process.env.FISH_API_KEY ||
      process.env.FISH_AUDIO_API_KEY ||
      ""
    ).trim();

    // Prefer Fish whenever a key exists unless user explicitly forced cartesia-only
    const wantFish =
      !!fishKey &&
      (provider === "fish" ||
        provider === "fish-audio" ||
        provider === "local" ||
        provider === "auto" ||
        // Stale AppData may still say cartesia — Fish key wins if present
        (provider === "cartesia" && !!fishKey));

    if (wantFish && fishKey) {
      chain.push(
        new FishAudioTTS(
          fishKey,
          settings.get("fishAudioModel") ||
            process.env.FISH_AUDIO_MODEL ||
            "s2-pro",
          settings.get("fishAudioVoiceId") ||
            process.env.FISH_AUDIO_VOICE_ID ||
            ""
        )
      );
    }

    // Cartesia only when explicitly selected AND no Fish key (or fish not available)
    if (provider === "cartesia" && !fishKey) {
      const apiKey = (
        settings.get("cartesiaApiKey") ||
        process.env.CARTESIA_API_KEY ||
        ""
      ).trim();
      if (apiKey) {
        chain.push(
          new CartesiaTTS(
            apiKey,
            settings.get("cartesiaVoiceId") ||
              process.env.CARTESIA_VOICE_ID ||
              DEFAULT_CARTESIA_FEMALE_VOICE_ID,
            settings.get("cartesiaModelId") ||
              process.env.CARTESIA_MODEL_ID ||
              "sonic-3.5"
          )
        );
      }
    }
  }

  chain.push(new KokoroLocalTTS());
  chain.push(new NativeSapiTTS());
  chain.push(new LocalTTS({ rate: 2 }));

  return new ChainedTTS(chain);
}
