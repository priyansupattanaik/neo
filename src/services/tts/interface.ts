/**
 * TTS factory — production chain:
 *   1. Fish Audio (natural cloud) when FISH_API_KEY set and provider allows
 *   2. Kokoro local neural when available
 *   3. Native SAPI via Neo.WinCore
 *   4. PowerShell System.Speech
 *
 * File role: single entry for SpeakAgent. Failures fall through the chain
 * so Neo is never mute; Fish is preferred for quality.
 */
import { SettingsStore } from "../../main/settings";
import { FishAudioTTS } from "./fish-audio";
import { KokoroLocalTTS } from "./kokoro-local";
import { NativeSapiTTS } from "./native-sapi";
import { LocalTTS } from "./local";
import type { FishSpeakOpts } from "./fish-audio";

export interface TTSProvider {
  speak(text: string, opts?: FishSpeakOpts): Promise<void>;
  stop(): void;
}

class ChainedTTS implements TTSProvider {
  constructor(private readonly providers: TTSProvider[]) {}

  async speak(text: string, opts?: FishSpeakOpts): Promise<void> {
    this.stop();
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    let last: unknown;
    for (const p of this.providers) {
      try {
        await p.speak(clean, opts);
        return;
      } catch (e) {
        last = e;
        try {
          p.stop();
        } catch {
          /* ignore */
        }
      }
    }
    throw last instanceof Error ? last : new Error(String(last || "TTS failed"));
  }

  stop(): void {
    for (const p of this.providers) {
      try {
        p.stop();
      } catch {
        /* ignore */
      }
    }
  }
}

export function createTTSProvider(settings: SettingsStore): TTSProvider {
  if (settings.isHipaaMode()) {
    // Offline-only chain in privacy mode
    return new ChainedTTS([new KokoroLocalTTS(), new NativeSapiTTS(), new LocalTTS({ rate: 2 })]);
  }

  const provider = String(settings.get("ttsProvider") || "fish").toLowerCase();
  const fishKey = (
    settings.get("fishAudioApiKey") ||
    process.env.FISH_API_KEY ||
    process.env.FISH_AUDIO_API_KEY ||
    ""
  ).trim();
  const chain: TTSProvider[] = [];

  const wantFish =
    fishKey &&
    (provider === "fish" ||
      provider === "fish-audio" ||
      provider === "auto" ||
      provider === "local");

  if (wantFish) {
    chain.push(
      new FishAudioTTS(
        fishKey,
        settings.get("fishAudioModel") ||
          process.env.FISH_AUDIO_MODEL ||
          "s2.1-pro-free",
        settings.get("fishAudioVoiceId") ||
          process.env.FISH_AUDIO_VOICE_ID ||
          process.env.FISH_REFERENCE_ID ||
          ""
      )
    );
  }

  // Offline neural + SAPI always available after Fish (or as primary if no Fish key)
  chain.push(new KokoroLocalTTS());
  chain.push(new NativeSapiTTS());
  chain.push(new LocalTTS({ rate: 2 }));

  return new ChainedTTS(chain);
}

/** For readiness UI — does not start workers. */
export function ttsReadiness(settings: SettingsStore): {
  fish: boolean;
  offline: boolean;
  primary: string;
} {
  const fish = !!(
    settings.get("fishAudioApiKey") ||
    process.env.FISH_API_KEY ||
    process.env.FISH_AUDIO_API_KEY
  )?.toString().trim();
  return {
    fish,
    offline: true,
    primary: fish ? "fish" : "offline (kokoro/sapi)",
  };
}
