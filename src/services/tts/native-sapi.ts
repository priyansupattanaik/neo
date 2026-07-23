import { getActiveNativeCore } from "../../main/native-core";
import { TTSProvider } from "./interface";

export class NativeSapiTTS implements TTSProvider {
  private cancelled = false;
  async speak(text: string, _opts?: unknown): Promise<void> {
    this.stop();
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    const native = getActiveNativeCore();
    if (!native) throw new Error("Native SAPI is unavailable");
    this.cancelled = false;
    const response = await native.request(
      "speak_sapi",
      { text: clean, rate: Number(process.env.NEO_TTS_RATE || 2), volume: 100 },
      8000
    );
    if (!response.success) throw new Error(response.structuredError?.message || "SAPI speech failed");
    while (!this.cancelled) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const state = await native.request<{ speaking: boolean }>("get_tts_state", {}, 1000);
      if (!state.success || !state.result?.speaking) return;
    }
  }
  stop(): void {
    this.cancelled = true;
    const native = getActiveNativeCore();
    if (native) void native.request("stop_playback", {}, 1000).catch(() => undefined);
  }
}
