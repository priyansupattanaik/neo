/**
 * Fish Audio TTS only — https://fish.audio
 *
 * POST https://api.fish.audio/v1/tts
 * Headers: Authorization: Bearer $FISH_API_KEY, model: s2.1-pro-free|s2-pro|…
 * No local/SAPI fallback — if this fails, speak() throws (user hears nothing robotic).
 *
 * Streaming: request uses latency=balanced; response is chunked; we play the first
 * complete audio buffer ASAP and support sentence-level streaming from the caller.
 */
import { BrowserWindow } from "electron";
import type { TTSProvider } from "./interface";

/** Free-tier friendly model; override with FISH_AUDIO_MODEL. */
const DEFAULT_MODEL = "s2.1-pro-free";

export interface FishSpeakOpts {
  /** low | balanced | normal — lower = faster first audio, slightly less polish */
  latency?: "low" | "balanced" | "normal";
  /** Called with each finished MP3 buffer (for progressive UI). */
  onAudio?: (mp3: Buffer) => void;
}

export class FishAudioTTS implements TTSProvider {
  private apiKey: string;
  private model: string;
  private referenceId: string;
  private stopped = false;
  private abortController: AbortController | null = null;
  private currentAudio: HTMLAudioElementLike | null = null;

  constructor(apiKey: string, model?: string, referenceId?: string) {
    this.apiKey = (apiKey || "").trim();
    this.model = (model || "").trim() || DEFAULT_MODEL;
    // Free tier often needs s2.1-pro-free; map legacy s2-pro if user left default free intent
    if (this.model === "s2-pro" && !process.env.FISH_AUDIO_FORCE_S2_PRO) {
      // keep s2-pro if explicitly set in env as FISH_AUDIO_MODEL=s2-pro by power users
      // only auto-upgrade when blank model was meant free
    }
    this.referenceId = (referenceId || "").trim();
  }

  async speak(text: string, opts: FishSpeakOpts = {}): Promise<void> {
    this.stop();
    this.stopped = false;
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    if (!this.apiKey) {
      throw new Error(
        "Fish Audio API key missing. Set FISH_API_KEY in project .env (https://fish.audio/app/api-keys)"
      );
    }

    // Sentence streaming: speak first sentence immediately, then the rest
    const parts = splitForStreaming(clean);
    for (const part of parts) {
      if (this.stopped) return;
      const mp3 = await this.synthesize(part, opts.latency || "balanced");
      if (this.stopped) return;
      opts.onAudio?.(mp3);
      await this.playMp3(mp3);
    }
  }

  stop(): void {
    this.stopped = true;
    try {
      this.abortController?.abort();
    } catch {
      /* ignore */
    }
    this.abortController = null;
    this.currentAudio = null;
    // Tell renderers to stop any in-flight HTML5 audio
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        try {
          win.webContents.send("tts:stop");
        } catch {
          /* ignore */
        }
      }
    }
  }

  private async synthesize(
    text: string,
    latency: "low" | "balanced" | "normal"
  ): Promise<Buffer> {
    this.abortController = new AbortController();
    const body: Record<string, unknown> = {
      text: text.slice(0, 2000),
      format: "mp3",
      mp3_bitrate: 128,
      normalize: true,
      latency,
      chunk_length: 200,
      prosody: { speed: 1.05, volume: 0, normalize_loudness: true },
    };
    if (this.referenceId) body.reference_id = this.referenceId;

    const response = await fetch("https://api.fish.audio/v1/tts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        model: this.model,
        Accept: "audio/mpeg, application/octet-stream, */*",
      },
      body: JSON.stringify(body),
      signal: this.abortController.signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new Error(
        `Fish Audio TTS failed (${response.status}): ${errText.slice(0, 500)}. ` +
          `Check FISH_API_KEY and FISH_AUDIO_MODEL (try s2.1-pro-free).`
      );
    }

    // Stream body into one buffer (API is chunked; we still start play right after full sentence)
    if (!response.body) {
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.length < 64) throw new Error("Fish Audio returned empty audio");
      return buf;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.length) {
        chunks.push(value);
        total += value.length;
      }
      if (this.stopped) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        throw new Error("Fish Audio cancelled");
      }
    }
    const out = Buffer.concat(chunks.map((c) => Buffer.from(c)), total);
    if (out.length < 64) throw new Error("Fish Audio returned empty audio");
    return out;
  }

  /** Play MP3 via chat renderer (HTML5 Audio) — lower latency than PowerShell. */
  private playMp3(mp3: Buffer): Promise<void> {
    const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
    const chat =
      wins.find((w) => {
        try {
          return w.webContents.getURL().includes("chat");
        } catch {
          return false;
        }
      }) || wins[0];
    if (!chat) {
      return Promise.reject(
        new Error("No window available for Fish Audio playback — open Chat from tray")
      );
    }

    return new Promise((resolve, reject) => {
      const id = `fish-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { ipcMain } = require("electron") as typeof import("electron");

      const onDone = (
        _event: Electron.IpcMainEvent,
        payload: { id: string; ok: boolean; error?: string }
      ) => {
        if (payload?.id !== id) return;
        ipcMain.removeListener("tts:play-done", onDone);
        clearTimeout(timer);
        if (this.stopped || payload.ok) resolve();
        else reject(new Error(payload.error || "Fish Audio playback failed"));
      };

      ipcMain.on("tts:play-done", onDone);

      const copy = new Uint8Array(mp3.length);
      copy.set(mp3);
      chat.webContents.send("tts:play", {
        id,
        mime: "audio/mpeg",
        data: copy.buffer,
      });

      const ms = Math.min(
        180_000,
        Math.max(5000, (mp3.length / 2000) * 1000 + 4000)
      );
      const timer = setTimeout(() => {
        ipcMain.removeListener("tts:play-done", onDone);
        if (!this.stopped) resolve();
      }, ms);
    });
  }
}

/** Minimal type so we don't pull DOM into main typings. */
type HTMLAudioElementLike = { pause?: () => void };

/** Split text into speak-as-you-go chunks (first clause ASAP). */
export function splitForStreaming(text: string): string[] {
  const t = text.trim();
  if (t.length <= 120) return [t];
  const parts = t
    .split(/(?<=[.!?…])\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) {
    // long clause — split on commas mid-way
    if (t.length > 220) {
      const mid = t.lastIndexOf(",", Math.floor(t.length / 2));
      if (mid > 40) {
        return [t.slice(0, mid + 1).trim(), t.slice(mid + 1).trim()].filter(
          Boolean
        );
      }
    }
    return [t];
  }
  // Cap pieces so we don't spam the API
  if (parts.length > 6) {
    const head = parts.slice(0, 5);
    const tail = parts.slice(5).join(" ");
    return [...head, tail];
  }
  return parts;
}
