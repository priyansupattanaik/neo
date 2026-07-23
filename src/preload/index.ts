import { contextBridge, ipcRenderer } from "electron";

const api = {
  onRecordingChanged: (callback: (isRecording: boolean) => void) => {
    ipcRenderer.on("hotkey:recording-changed", (_event, isRecording) => {
      callback(isRecording);
    });
  },

  onDictationRecordingChanged: (callback: (isRecording: boolean) => void) => {
    ipcRenderer.on("hotkey:dictation-recording-changed", (_event, isRecording) => {
      callback(isRecording);
    });
  },

  onPoint: (
    callback: (
      tags: Array<{ x: number; y: number; label: string; screen: number }>
    ) => void
  ) => {
    ipcRenderer.on("overlay:point", (_event, tags) => {
      callback(tags);
    });
  },

  /** Neo-style triangle flight path */
  onFly: (
    callback: (data: {
      points: Array<{ x: number; y: number; rot?: number }>;
      absolute?: Array<{ x: number; y: number; rot?: number }>;
      label?: string;
      durationMs?: number;
      click?: boolean;
      mode?: string;
    }) => void
  ) => {
    ipcRenderer.on("overlay:fly", (_event, data) => {
      callback(data);
    });
  },

  onFlySettle: (
    callback: (data: {
      x: number;
      y: number;
      label?: string;
      click?: boolean;
    }) => void
  ) => {
    ipcRenderer.on("overlay:fly-settle", (_event, data) => {
      callback(data);
    });
  },

  /** Hide residual overlay triangle (single-cursor model). */
  onClearPointer: (callback: () => void) => {
    ipcRenderer.on("overlay:clear-pointer", () => {
      callback();
    });
  },

  onTTSPlay: (
    callback: (payload: {
      id: string;
      mime: string;
      data: ArrayBuffer;
    }) => void
  ) => {
    ipcRenderer.on("tts:play", (_event, data) => {
      callback(data);
    });
  },

  onTTSStop: (callback: () => void) => {
    ipcRenderer.on("tts:stop", () => {
      callback();
    });
  },

  /** Renderer finished playing a tts:play buffer */
  notifyTTSPlayDone: (id: string, ok: boolean, error?: string) => {
    ipcRenderer.send("tts:play-done", { id, ok, error });
  },

  onVoiceTranscript: (callback: (transcript: string) => void) => {
    ipcRenderer.on("voice:transcript", (_event, transcript) => {
      callback(transcript);
    });
  },

  onCursorBuddy: (callback: (x: number, y: number) => void) => {
    ipcRenderer.on("overlay:cursor-buddy", (_event, x, y) => {
      callback(x, y);
    });
  },

  onCursorBuddyVisible: (callback: (visible: boolean) => void) => {
    ipcRenderer.on("overlay:cursor-buddy-visible", (_event, visible) => {
      callback(visible);
    });
  },

  onStage: (callback: (data: { stage: string; label: string }) => void) => {
    ipcRenderer.on("companion:stage", (_event, data) => {
      callback(data);
    });
  },

  onThinking: (
    callback: (data: { active: boolean; label?: string }) => void
  ) => {
    ipcRenderer.on("overlay:thinking", (_event, data) => {
      callback(data);
    });
  },

  /** Companion cursor visual state: idle | listening | thinking | speaking */
  onCompanionState: (callback: (state: string) => void) => {
    ipcRenderer.on("companion:visual-state", (_event, state) => {
      callback(state);
    });
  },

  /**
   * Live mic energy. Payload is either a legacy RMS number or
   * { rms, bands } where bands are 0..1 frequency bins for natural waveform.
   */
  onAudioLevel: (
    callback: (
      level: number | { rms: number; bands?: number[] }
    ) => void
  ) => {
    ipcRenderer.on("audio:level", (_event, level) => {
      callback(level);
    });
  },

  /** Brush trail for Alt+circle explain (Neo-style ink) */
  onTrail: (
    callback: (data: {
      points: Array<{ x: number; y: number; t?: number }>;
      drawing: boolean;
      fadeMs?: number;
      color?: string;
      width?: number;
      hint?: string;
    }) => void
  ) => {
    ipcRenderer.on("overlay:trail", (_event, data) => {
      callback(data);
    });
  },

  /** Answer from circle-explain gesture */
  onCircleExplain: (callback: (data: { answer: string }) => void) => {
    ipcRenderer.on("circle:explain", (_event, data) => {
      callback(data);
    });
  },

  getLocalReadiness: () => ipcRenderer.invoke("local:readiness"),
  getVerificationState: () => ipcRenderer.invoke("verification:state"),
  continueVerificationStep: () => ipcRenderer.invoke("verification:continue"),
  cancelVerificationTask: () => ipcRenderer.invoke("verification:cancel"),
  getDiagnosticsStatus: () => ipcRenderer.invoke("diagnostics:status"),
  clearDiagnostics: () => ipcRenderer.invoke("diagnostics:clear"),
  listDiagnosticDevices: () => ipcRenderer.invoke("diagnostics:devices"),
  startDiagnosticMicTest: (deviceId?: string) => ipcRenderer.invoke("diagnostics:micStart", deviceId),
  stopDiagnosticMicTest: () => ipcRenderer.invoke("diagnostics:micStop"),
  playDiagnosticMicTest: (kind: "raw" | "processed") => ipcRenderer.invoke("diagnostics:play", kind),
  stopDiagnosticPlayback: () => ipcRenderer.invoke("diagnostics:stopPlayback"),
  listAgencyAgents: () => ipcRenderer.invoke("agency:list"),
  getActiveAgencyAgent: () => ipcRenderer.invoke("agency:active"),
  activateAgencyAgent: (query: string) => ipcRenderer.invoke("agency:activate", query),
  deactivateAgencyAgent: () => ipcRenderer.invoke("agency:deactivate"),

  listConversations: () => ipcRenderer.invoke("conversation:list"),
  newConversation: (title?: string) => ipcRenderer.invoke("conversation:new", title),
  resumeConversation: (sessionId: string) => ipcRenderer.invoke("conversation:resume", sessionId),
  renameConversation: (sessionId: string, title: string) => ipcRenderer.invoke("conversation:rename", sessionId, title),
  deleteConversation: (sessionId: string) => ipcRenderer.invoke("conversation:delete", sessionId),
  setMemoryMode: (memoryEnabled: boolean, privateSession: boolean) => ipcRenderer.invoke("conversation:mode", memoryEnabled, privateSession),
  clearAllConversations: () => ipcRenderer.invoke("conversation:clearAll"),
  exportConversation: (sessionId: string) => ipcRenderer.invoke("conversation:export", sessionId),
  getMigrationStatus: () => ipcRenderer.invoke("settings:migrationStatus"),
  cleanupLegacyData: () => ipcRenderer.invoke("settings:cleanupLegacy"),
  getSettings: () => ipcRenderer.invoke("settings:getAll"),
  setSetting: (key: string, value: unknown) =>
    ipcRenderer.invoke("settings:set", key, value),

  sendQuery: (text: string): Promise<string> =>
    ipcRenderer.invoke("chat:query", text),

  sendAudioRecording: (
    audioData: ArrayBuffer,
    meta?: { rms?: number; durationMs?: number; sourceSampleRate?: number; sourceChannelCount?: number; sourceDeviceId?: string; sourceDeviceName?: string }
  ): Promise<{ transcript?: string; response?: string; error?: string }> =>
    ipcRenderer.invoke("audio:recording-complete", audioData, meta),

  sendDictationRecording: (
    audioData: ArrayBuffer
  ): Promise<{ transcript?: string; error?: string }> =>
    ipcRenderer.invoke("audio:dictation-complete", audioData),

  /** Live mic level / FFT bands while recording (chat → main → buddy + overlay). */
  sendAudioLevel: (level: number | { rms: number; bands?: number[] }) => {
    ipcRenderer.send("audio:level", level);
  },

  ackRecording: (ok: boolean, detail?: string) =>
    ipcRenderer.invoke("hotkey:recording-ack", ok, detail),

  forceStopRecording: () => ipcRenderer.invoke("hotkey:force-stop-recording"),

  openExternal: (url: string) => {
    ipcRenderer.invoke("shell:openExternal", url);
  },

  minimizeWindow: () => ipcRenderer.invoke("window:minimize"),
  closeWindow: () => ipcRenderer.invoke("window:close"),
};

// Neo exposes one canonical renderer API; no legacy runtime alias.
contextBridge.exposeInMainWorld("neo", api);
