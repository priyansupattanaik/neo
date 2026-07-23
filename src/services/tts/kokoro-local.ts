import type { TTSProvider } from "./interface";
import { kokoroWorker } from "./kokoro-worker";
import { NativeSapiTTS } from "./native-sapi";

export class KokoroLocalTTS implements TTSProvider {
  private cancelled = false;
  private fallback = new NativeSapiTTS();
  async speak(text: string, _opts?: unknown): Promise<void> {
    this.stop();
    this.cancelled = false;
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    const health = await kokoroWorker().start().catch(() => null);
    if (!health?.success || !health.result?.offlineReady) return this.fallback.speak(clean);
    const started = await kokoroWorker().request<{ speaking: boolean }>("speak", { text: clean }, 180_000);
    if (!started.success) return this.fallback.speak(clean);
    while (!this.cancelled) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const state = await kokoroWorker().request<{ speaking: boolean; error?: string }>("state", {}, 1000);
      if (state.result?.error) return this.fallback.speak(clean);
      if (!state.success || !state.result?.speaking) return;
    }
  }
  stop(): void { this.cancelled = true; this.fallback.stop(); void kokoroWorker().request("stop", {}, 1000).catch(() => undefined); }
}
