import { globalShortcut, ipcMain, BrowserWindow } from "electron";
import { SettingsStore } from "./settings";
import { setVoiceBusy } from "./key-monitor";
import { getActiveNativeCore } from "./native-core";
import { beginTrace, traceLog } from "./trace";
import { neoConfig } from "../config/neo-config";

/**
 * Global push-to-talk and dictation hotkeys.
 * Recording is a TOGGLE (Electron globalShortcut has no key-up events):
 *   press once = start listening, press again = stop & process.
 */
interface NativeCaptureResult {
  path: string;
  deviceId?: string;
  nativeSampleRate?: number;
  nativeChannelCount?: number;
  nativeFormatTag?: number;
  nativeBitsPerSample?: number;
  packets?: number;
  silentPackets?: number;
  frames?: number;
  durationMs?: number;
  traceId?: string;
}
export class HotkeyManager {
  private settings: SettingsStore;
  private isRecording = false;
  private isDictating = false;
  private ensureChatReady: (() => Promise<void>) | null = null;
  private nativePollTimer: ReturnType<typeof setInterval> | null = null;
  private nativePollBusy = false;
  private nativePollFailures = 0;
  private nativePollBackoffUntil = 0;
  private activeTraceId: string | null = null;
  private nativeCaptureHandler: ((wavPath: string, dictation: boolean, metadata: NativeCaptureResult) => Promise<{ error?: string }>) | null = null;
  /** Auto-stop long hold-to-talk before native max duration drops the buffer. */
  private captureWatchTimer: ReturnType<typeof setInterval> | null = null;
  private captureStartedAt = 0;
  private captureIsDictation = false;

  constructor(settings: SettingsStore) {
    this.settings = settings;
  }

  /**
   * Called from main so PTT can reopen the chat window (mic capture lives there).
   */
  setEnsureChatReady(fn: () => Promise<void>): void {
    this.ensureChatReady = fn;
  }
  setNativeCaptureHandler(handler: (wavPath: string, dictation: boolean, metadata: NativeCaptureResult) => Promise<{ error?: string }>): void {
    this.nativeCaptureHandler = handler;
  }


  register(): void {
    // Left-hand cluster: Ctrl+Shift+Space (PTT), Ctrl+Shift+Enter (dictation).
    // Circle uses CapsLock (left pinky) — see NEO_CIRCLE_VK. Override via .env.
    const hotkey = this.settings.get("pushToTalkHotkey", "Ctrl+Shift");
    const dictationHotkey = this.settings.get(
      "dictationHotkey",
      "Ctrl+Shift+Enter"
    );
    const pttCombo = normalizePttCombo(hotkey);

    void this.registerNativeOrCompatibility(pttCombo, dictationHotkey);

    ipcMain.handle("hotkey:isRecording", () => this.isRecording);

    // Renderer reports mic start failure so we don't stay stuck "recording".
    ipcMain.handle("hotkey:recording-ack", (_event, ok: boolean, detail?: string) => {
      if (!ok && this.isRecording) {
        console.warn("[Neo] Mic start failed in renderer:", detail || "unknown");
        this.isRecording = false;
        setVoiceBusy(false);
        this.broadcastRecording(false);
      }
    });

    // Allow chat UI to force-stop if user cancels.
    ipcMain.handle("hotkey:force-stop-recording", () => {
      if (this.isRecording) {
        this.isRecording = false;
        setVoiceBusy(false);
        this.broadcastRecording(false);
      }
    });
  }

  private async registerNativeOrCompatibility(pttCombo: string, dictationCombo: string): Promise<void> {
    const native = getActiveNativeCore();
    if (native) {
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          const response = await native.request("register_hotkeys", { hotkeys: [
            { id: "push_to_talk", keys: parseHotkeyKeys(pttCombo) },
            { id: "dictation", keys: parseHotkeyKeys(dictationCombo) },
          ] }, 3000);
          if (!response.success) throw new Error(response.structuredError?.message || "native registration failed");
          // 50ms is enough for hold detection; 20ms flooded the pipe under vision/TTS load
          this.nativePollTimer = setInterval(() => void this.pollNativeHotkeys(), 50);
          return;
        } catch (error) {
          if (attempt === 9) {
            console.warn(
              "[Neo] Native hold-to-talk unavailable; using toggle hotkeys:",
              error instanceof Error ? error.message : error
            );
          } else await new Promise(resolve => setTimeout(resolve, 150));
        }
      }
    }
    this.registerCompatibility(pttCombo, dictationCombo);
  }

  private registerCompatibility(pttCombo: string, dictationCombo: string): void {
    const pttOk = globalShortcut.register(pttCombo, () => void this.toggleRecording());
    const dictOk = globalShortcut.register(dictationCombo, () => void this.toggleDictation());
    if (!pttOk) console.error(`[Neo] Failed to register PTT hotkey: ${pttCombo}`);
    if (!dictOk) console.error(`[Neo] Failed to register dictation hotkey: ${dictationCombo}`);
  }

  private async pollNativeHotkeys(): Promise<void> {
    if (this.nativePollBusy) return;
    // Never back off while a capture is live — missing key-up kills long voice
    if (!this.isRecording && !this.isDictating && Date.now() < this.nativePollBackoffUntil) return;
    const native = getActiveNativeCore();
    if (!native) return;
    this.nativePollBusy = true;
    try {
      // Short timeout; native-core priority queue elevates this over UIA work
      const response = await native.request<{ events: Array<{ id: string; type: "down" | "up" }> }>(
        "get_hotkey_state",
        {},
        this.isRecording || this.isDictating ? 1500 : 800
      );
      if (!response.success || !response.result) return;
      this.nativePollFailures = 0;
      for (const event of response.result.events) {
        if (event.id === "push_to_talk") {
          if (event.type === "down" && !this.isRecording) await this.startNativeCapture(false);
          if (event.type === "up" && this.isRecording) await this.stopNativeCapture(false);
        } else if (event.id === "dictation" && event.type === "down") {
          if (this.isDictating) await this.stopNativeCapture(true);
          else await this.startNativeCapture(true);
        }
      }
    } catch {
      this.nativePollFailures += 1;
      // While recording, keep polling — do not disable the timer (long voice fix)
      if (!this.isRecording && !this.isDictating) {
        const delay = Math.min(8000, 400 * this.nativePollFailures);
        this.nativePollBackoffUntil = Date.now() + delay;
      }
      if (this.nativePollFailures === 1 || this.nativePollFailures % 20 === 0) {
        console.warn(
          `[Neo] Native hotkey poll timed out (x${this.nativePollFailures}); ${
            this.isRecording || this.isDictating
              ? "still listening — will keep polling"
              : "toggle hotkeys still work"
          }`
        );
      }
      if (
        this.nativePollFailures >= 8 &&
        this.nativePollTimer &&
        !this.isRecording &&
        !this.isDictating
      ) {
        clearInterval(this.nativePollTimer);
        this.nativePollTimer = null;
      }
    } finally {
      this.nativePollBusy = false;
    }
  }
  private async startNativeCapture(dictation: boolean): Promise<void> {
    if ((dictation && this.isRecording) || (!dictation && this.isDictating)) return;
    const native = getActiveNativeCore();
    if (!native || !this.nativeCaptureHandler) {
      this.broadcastStage("error", "Native audio capture is unavailable");
      return;
    }
    try {
      this.activeTraceId = beginTrace();
      traceLog("hotkey", dictation ? "dictation capture start" : "push-to-talk capture start");
      // Barge-in: stop speech before opening the microphone.
      await native.request("stop_playback", {}, 1000).catch(() => undefined);
      const maxMs = neoConfig().localAudio.sttMaxUtteranceMs;
      const response = await native.request("start_audio_capture", { maxDurationMs: maxMs }, 7000);
      if (!response.success) throw new Error(response.structuredError?.message || "native capture failed to start");
      if (dictation) this.isDictating = true;
      else this.isRecording = true;
      this.captureIsDictation = dictation;
      this.captureStartedAt = Date.now();
      setVoiceBusy(true);
      this.broadcastStage(
        "recording",
        dictation
          ? "Dictating… press the hotkey again to stop"
          : "Listening… hold and speak, release when finished (long answers OK)"
      );
      this.startCaptureWatch(maxMs);
    } catch (error) {
      setVoiceBusy(false);
      this.broadcastStage("error", error instanceof Error ? error.message : String(error));
    }
  }

  private startCaptureWatch(maxMs: number): void {
    if (this.captureWatchTimer) clearInterval(this.captureWatchTimer);
    // Auto-stop a few seconds before native max so we still flush a valid WAV
    const stopAt = Math.max(5_000, maxMs - 2_000);
    this.captureWatchTimer = setInterval(() => {
      if (!this.isRecording && !this.isDictating) {
        if (this.captureWatchTimer) clearInterval(this.captureWatchTimer);
        this.captureWatchTimer = null;
        return;
      }
      const elapsed = Date.now() - this.captureStartedAt;
      if (elapsed >= stopAt) {
        const dictation = this.captureIsDictation;
        void this.stopNativeCapture(dictation);
        this.broadcastStage(
          "transcribing",
          "Max listening length reached — processing everything you said…"
        );
      } else if (elapsed >= 8_000 && elapsed % 4000 < 600) {
        const left = Math.max(0, Math.round((stopAt - elapsed) / 1000));
        this.broadcastStage(
          "recording",
          `Listening… ${Math.round(elapsed / 1000)}s (release to finish, ~${left}s max left)`
        );
      }
    }, 500);
  }

  private async stopNativeCapture(dictation: boolean): Promise<void> {
    const native = getActiveNativeCore();
    if (!native || !this.nativeCaptureHandler) return;
    if (this.captureWatchTimer) {
      clearInterval(this.captureWatchTimer);
      this.captureWatchTimer = null;
    }
    if (dictation) this.isDictating = false;
    else this.isRecording = false;
    setVoiceBusy(false);
    this.broadcastStage("transcribing", dictation ? "Dictating…" : "Processing your voice…");
    try {
      if (this.activeTraceId) beginTrace(this.activeTraceId);
      traceLog("hotkey", "capture stop");
      // Long captures need more than 7s to flush WAV to disk
      const response = await native.request<NativeCaptureResult>("stop_audio_capture", {}, 30_000);
      if (!response.success || !response.result?.path) throw new Error(response.structuredError?.message || "native capture failed to stop");
      response.result.traceId = this.activeTraceId || undefined;
      const result = await this.nativeCaptureHandler(response.result.path, dictation, response.result);
      this.activeTraceId = null;
      if (result.error) this.broadcastStage("error", result.error.slice(0, 120));
    } catch (error) {
      this.broadcastStage("error", error instanceof Error ? error.message : String(error));
    }
  }
  private async toggleRecording(): Promise<void> {
    if (this.isDictating) return;

    if (!this.isRecording) {
      // Starting — chat must exist so getUserMedia can run.
      try {
        if (this.ensureChatReady) {
          await this.ensureChatReady();
        }
      } catch (err) {
        console.error(
          "[Neo] Could not open chat for PTT:",
          err instanceof Error ? err.message : err
        );
        this.broadcastStage("error", "Open the chat window to use voice");
        return;
      }

      this.isRecording = true;
      setVoiceBusy(true); // pause circle-explain while voice is active
      this.broadcastRecording(true);
      this.broadcastStage("recording", "Listening… press hotkey again to stop");
    } else {
      this.isRecording = false;
      setVoiceBusy(false);
      this.broadcastRecording(false);
      this.broadcastStage("transcribing", "Processing your voice…");
    }
  }

  private async toggleDictation(): Promise<void> {
    if (this.isRecording) return;

    this.isDictating = !this.isDictating;
    setVoiceBusy(this.isDictating);

    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send(
          "hotkey:dictation-recording-changed",
          this.isDictating
        );
      }
    });

  }

  private broadcastRecording(isRecording: boolean): void {
    setVoiceBusy(isRecording || this.isDictating);
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send("hotkey:recording-changed", isRecording);
      }
    });
  }

  private broadcastStage(stage: string, label: string): void {
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send("companion:stage", { stage, label });
      }
    });
    // Companion cursor waveform
    const visual =
      stage === "recording"
        ? "listening"
        : stage === "done"
          ? "idle"
          : "thinking";
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send("companion:visual-state", visual);
      }
    });
  }

  unregister(): void {
    globalShortcut.unregisterAll();
  }
}

/** Ensure PTT is always a full chord ending in Space (unless already ends with a key). */
function normalizePttCombo(hotkey: string): string {
  const h = (hotkey || "Ctrl+Shift").trim();
  if (/\+(space|f\d{1,2}|[a-z0-9]|insert|period|oem_period|\.|escape|enter)$/i.test(h)) {
    return h;
  }
  return `${h}+Space`;
}

function parseHotkeyKeys(combo: string): number[] {
  const map: Record<string, number> = {
    ctrl: 0x11,
    control: 0x11,
    shift: 0x10,
    alt: 0x12,
    win: 0x5b,
    meta: 0x5b,
    super: 0x5b,
    space: 0x20,
    enter: 0x0d,
    escape: 0x1b,
    esc: 0x1b,
    insert: 0x2d,
    period: 0xbe,
    oem_period: 0xbe,
    ".": 0xbe,
    comma: 0xbc,
    ";": 0xba,
    f1: 0x70,
    f2: 0x71,
    f3: 0x72,
    f4: 0x73,
    f5: 0x74,
    f6: 0x75,
    f7: 0x76,
    f8: 0x77,
    f9: 0x78,
    f10: 0x79,
    f11: 0x7a,
    f12: 0x7b,
  };
  return combo.split("+").map((part) => {
    const normalized = part.trim().toLowerCase();
    if (map[normalized] != null) return map[normalized];
    if (/^[a-z]$/.test(normalized)) return normalized.toUpperCase().charCodeAt(0);
    if (/^[0-9]$/.test(normalized)) return normalized.charCodeAt(0);
    throw new Error(`Unsupported hotkey key: ${part}`);
  });
}