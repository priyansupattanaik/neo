/**
 * Speak agent — async TTS so chat text returns immediately.
 * Fish → Kokoro → SAPI chain lives in createTTSProvider.
 */
import { SettingsStore } from "./settings";
import { createTTSProvider } from "../services/tts/interface";
import { cleanSpeechText } from "../services/tts/text-cleanup";
import { stageLabel } from "../agents/crew";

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
  }
): Promise<{ answer: string; speaking: boolean }> {
  if (opts.ttsEnabled && answer) {
    opts.broadcastStage("speaking", stageLabel("speak"));
    const speakText = cleanSpeechText(answer, 420);
    void (async () => {
      try {
        const tts = createTTSProvider(opts.settings);
        await tts.speak(speakText, { latency: "balanced" });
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
