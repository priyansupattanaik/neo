/**
 * Speak agent — async Cartesia TTS so chat text returns immediately.
 * Failures surface as stage errors; no alternate provider.
 */
import { SettingsStore } from "./settings";
import { createTTSProvider } from "../services/tts/interface";
import { cleanSpeechText } from "../services/tts/text-cleanup";

export type SpeechBroadcast = (stage: string, label: string) => void;

/**
 * Fire-and-forget TTS. Returns whether speech started so callers
 * can avoid clobbering the "speaking" visual state.
 */
export async function finishWithSpeech(
  answer: string,
  opts: {
    ttsEnabled: boolean;
    settings: SettingsStore;
    broadcastStage: SpeechBroadcast;
    /** Spoken cap (lessons need more than short status replies). */
    speechMaxChars?: number;
  }
): Promise<{ answer: string; speaking: boolean }> {
  if (opts.ttsEnabled && answer) {
    // Overlay/chat show green “Neo · Answering…” indicator for the whole speak path
    opts.broadcastStage("speaking", "Neo · Answering…");
    const speakText = cleanSpeechText(answer, opts.speechMaxChars ?? 420);
    void (async () => {
      try {
        const tts = createTTSProvider(opts.settings);
        await tts.speak(speakText);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        opts.broadcastStage("error", msg.slice(0, 120));
      } finally {
        opts.broadcastStage("done", "");
      }
    })();
    return { answer, speaking: true };
  }
  return { answer, speaking: false };
}
