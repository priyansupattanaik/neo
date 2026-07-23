import { app } from "electron";
import * as fs from "fs";
import * as path from "path";
import { envSnapshot, loadDotEnvFile, parseEnvBoolean } from "./env";
import { neoConfig } from "../config/neo-config";
import { DEFAULT_VISION_MODEL } from "../services/vision-models";
import { cleanupMigratedLegacyData, migrateLegacyUxSettings, SettingsMigrationStatus } from "./settings-migration";

interface SettingsSchema {
  /** Vision provider: auto tries NVIDIA then Groq (or reverse with NEO_PREFER_GROQ). */
  aiProvider: "auto" | "nvidia" | "groq";
  /** NVIDIA NIM (build.nvidia.com) — vision + chat. From .env only. */
  nvidiaNimApiKey: string;
  nvidiaModel: string;
  /** Groq (console.groq.com) — alternate vision. From .env only. */
  groqApiKey: string;
  groqModel: string;
  /** OpenAI key used only for Whisper / OpenAI TTS. From .env only. */
  openaiApiKey: string;
  assemblyaiApiKey: string;
  elevenlabsApiKey: string;
  cartesiaApiKey: string;
  /** Fish Audio TTS — https://fish.audio — from .env only */
  fishAudioApiKey: string;
  fishAudioModel: string;
  fishAudioVoiceId: string;
  transcriptionProvider: "faster-whisper-local" | "assemblyai" | "openai" | "whisper-local" | "groq";
  ttsEnabled: boolean;
  ttsProvider: "elevenlabs" | "openai" | "local" | "cartesia" | "edge" | "winrt" | "fish" | "fish-audio";
  elevenlabsVoiceId: string;
  openaiTtsVoice: string;
  cartesiaVoiceId: string;
  cartesiaModelId: string;
  pushToTalkHotkey: string;
  dictationHotkey: string;
  alwaysOnTop: boolean;
  cursorBuddyEnabled: boolean;
  autoClickEnabled: boolean;
  memoryEnabled: boolean;
  privateSession: boolean;
  hipaaMode: boolean;
}

/** Never persisted from UI — always sourced from .env / process.env */
const ENV_ONLY_KEYS: Array<keyof SettingsSchema> = [
  "aiProvider",
  "nvidiaNimApiKey",
  "nvidiaModel",
  "groqApiKey",
  "groqModel",
  "openaiApiKey",
  "assemblyaiApiKey",
  "elevenlabsApiKey",
  "cartesiaApiKey",
  "cartesiaVoiceId",
  "cartesiaModelId",
  "fishAudioApiKey",
  "fishAudioModel",
  "fishAudioVoiceId",
  "elevenlabsVoiceId",
  "openaiTtsVoice",
  "transcriptionProvider",
  "ttsProvider",
  "ttsEnabled",
  "pushToTalkHotkey",
  "dictationHotkey",
  "hipaaMode",
];

const defaults: SettingsSchema = {
  aiProvider: "auto",
  nvidiaNimApiKey: "",
  nvidiaModel: "nvidia/llama-3.1-nemotron-nano-vl-8b-v1",
  groqApiKey: "",
  groqModel: "qwen/qwen3.6-27b",
  openaiApiKey: "",
  assemblyaiApiKey: "",
  elevenlabsApiKey: "",
  cartesiaApiKey: "",
  fishAudioApiKey: "",
  fishAudioModel: "s2-pro",
  fishAudioVoiceId: "",
  /** Default groq (free Whisper); falls back in createTranscriptionProvider. */
  transcriptionProvider: "faster-whisper-local",
  ttsEnabled: true,
  /** Fish Audio when FISH_API_KEY is set; otherwise local SAPI chain. */
  ttsProvider: "fish",
  elevenlabsVoiceId: "kPzsL2i3teMYv0FxEYQ6",
  openaiTtsVoice: "alloy",
  /**
   * Legacy optional Cartesia voice preset (not Neo identity)
   * (docs.cartesia.ai sonic-3.5 voice picks).
   * Skylar alt: db6b0ed5-d5d3-463d-ae85-518a07d3c2b4
   */
  cartesiaVoiceId: "f786b574-daa5-4673-aa0c-cbe3e8534c02",
  cartesiaModelId: "sonic-3.5",
  pushToTalkHotkey: "Ctrl+Shift",
  dictationHotkey: "Ctrl+Alt+D",
  alwaysOnTop: false,
  cursorBuddyEnabled: true,
  autoClickEnabled: true,
  memoryEnabled: true,
  privateSession: false,
  hipaaMode: false,
};

function normalizeTranscriptionProvider(
  value: string | undefined
): SettingsSchema["transcriptionProvider"] {
  if (
    value === "faster-whisper-local" ||
    value === "openai" ||
    value === "whisper-local" ||
    value === "groq" ||
    value === "assemblyai"
  ) {
    return value;
  }
  return "faster-whisper-local";
}

function normalizeTtsProvider(
  value: string | undefined
): SettingsSchema["ttsProvider"] {
  if (
    value === "openai" ||
    value === "local" ||
    value === "elevenlabs" ||
    value === "cartesia" ||
    value === "edge" ||
    value === "winrt" ||
    value === "fish" ||
    value === "fish-audio"
  ) {
    return value === "fish-audio" ? "fish" : value;
  }
  // Default to Fish when a key is present in the environment
  if (
    process.env.FISH_API_KEY?.trim() ||
    process.env.FISH_AUDIO_API_KEY?.trim()
  ) {
    return "fish";
  }
  return "local";
}

/** Legacy optional Cartesia voice preset id. */
export const DEFAULT_CARTESIA_FEMALE_VOICE_ID =
  "f786b574-daa5-4673-aa0c-cbe3e8534c02";

function normalizeAiProvider(
  value: string | undefined
): SettingsSchema["aiProvider"] {
  if (value === "nvidia" || value === "groq" || value === "auto") return value;
  return "auto";
}

function readEnvSettings(env: Record<string, string>): Partial<SettingsSchema> {
  return {
    aiProvider: normalizeAiProvider(env.NEO_AI_PROVIDER || env.AI_PROVIDER),
    nvidiaNimApiKey: env.NVIDIA_NIM_API_KEY || env.NVIDIA_API_KEY || "",
    nvidiaModel:
      env.NEO_VISION_MODEL ||
      env.NVIDIA_MODEL ||
      env.NVIDIA_NIM_MODEL ||
      env.NVIDIA_NIM_VISION_MODEL ||
      "",
    groqApiKey: env.GROQ_API_KEY || "",
    groqModel: env.GROQ_VISION_MODEL || env.GROQ_MODEL || "",
    openaiApiKey: env.OPENAI_API_KEY || "",
    assemblyaiApiKey: env.ASSEMBLYAI_API_KEY || "",
    elevenlabsApiKey: env.ELEVENLABS_API_KEY || "",
    cartesiaApiKey: env.CARTESIA_API_KEY || "",
    fishAudioApiKey: env.FISH_API_KEY || env.FISH_AUDIO_API_KEY || "",
    fishAudioModel: env.FISH_AUDIO_MODEL || env.FISH_MODEL || "s2-pro",
    fishAudioVoiceId: env.FISH_AUDIO_VOICE_ID || env.FISH_REFERENCE_ID || "",
    transcriptionProvider: normalizeTranscriptionProvider(
      env.TRANSCRIPTION_PROVIDER
    ),
    ttsEnabled: parseEnvBoolean(env.TTS_ENABLED, defaults.ttsEnabled, "TTS_ENABLED"),
    ttsProvider: normalizeTtsProvider(env.TTS_PROVIDER || env.NEO_TTS_PROVIDER),
    elevenlabsVoiceId: env.ELEVENLABS_VOICE_ID || "",
    openaiTtsVoice: env.OPENAI_TTS_VOICE || "",
    cartesiaVoiceId: env.CARTESIA_VOICE_ID || "",
    cartesiaModelId: env.CARTESIA_MODEL_ID || "",
    pushToTalkHotkey: env.PUSH_TO_TALK_HOTKEY || "",
    dictationHotkey: env.DICTATION_HOTKEY || "",
    alwaysOnTop: parseEnvBoolean(env.ALWAYS_ON_TOP, defaults.alwaysOnTop, "ALWAYS_ON_TOP"),
    cursorBuddyEnabled: parseEnvBoolean(
      env.CURSOR_BUDDY_ENABLED ?? env.NEO_CURSOR_BUDDY,
      defaults.cursorBuddyEnabled
    ),
    autoClickEnabled: parseEnvBoolean(
      env.AUTO_CLICK_ENABLED,
      defaults.autoClickEnabled
    ),
    memoryEnabled: parseEnvBoolean(env.NEO_MEMORY_ENABLED, defaults.memoryEnabled, "NEO_MEMORY_ENABLED"),
    privateSession: parseEnvBoolean(env.NEO_PRIVATE_SESSION, defaults.privateSession, "NEO_PRIVATE_SESSION"),

    hipaaMode: parseEnvBoolean(env.HIPAA_MODE, defaults.hipaaMode, "HIPAA_MODE"),
  };
}

/**
 * Settings are driven by project `.env` (and process env).
 * UI does not edit API keys — only ephemeral UX flags may be toggled in memory.
 */
export class SettingsStore {
  private data: SettingsSchema;
  private filePath: string;
  private envPath: string;
  private migration: SettingsMigrationStatus | null = null;

  constructor() {
    const userDataPath = app.getPath("userData");

    this.filePath = path.join(userDataPath, "settings.json");
    try { this.migration = migrateLegacyUxSettings(userDataPath); } catch (error) { console.warn("[Neo] Legacy UX settings migration skipped:", error); }
    const cwd = process.cwd();
    const userEnvPath = path.join(userDataPath, ".env");
    const projectEnvPath = path.join(cwd, ".env");
    // Packaged: prefer AppData. Dev: project .env wins (load AppData first, then project overwrites).
    const packaged = app.isPackaged;
    this.envPath = process.env.NEO_ENV_PATH?.trim()
      ? path.resolve(process.env.NEO_ENV_PATH.trim())
      : packaged && fs.existsSync(userEnvPath)
        ? userEnvPath
        : fs.existsSync(projectEnvPath)
          ? projectEnvPath
          : userEnvPath;

    // Merge env files: base then override so project keys beat stale AppData cartesia, etc.
    if (fs.existsSync(userEnvPath) && this.envPath !== userEnvPath) {
      loadDotEnvFile(userEnvPath);
    }
    loadDotEnvFile(this.envPath);
    // Force-apply project file over process.env for TTS/provider keys in development
    if (!packaged && fs.existsSync(projectEnvPath)) {
      const forced = loadDotEnvFile(projectEnvPath);
      for (const [key, value] of Object.entries(forced)) {
        if (
          /^(TTS_|FISH_|CARTESIA_|TRANSCRIPTION_|GROQ_|NVIDIA_|NEO_TTS|NEO_STT|NEO_AI)/i.test(
            key
          )
        ) {
          process.env[key] = value;
        }
      }
    }
    const fromEnv = readEnvSettings(envSnapshot());

    this.data = { ...defaults };

    // Apply non-empty env values
    for (const [k, v] of Object.entries(fromEnv) as Array<
      [keyof SettingsSchema, SettingsSchema[keyof SettingsSchema] | undefined]
    >) {
      if (v === undefined || v === "") continue;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (this.data as any)[k] = v;
    }

    // Restore only validated UX preferences. Secrets/providers remain env-only.
    try {
      if (fs.existsSync(this.filePath)) {
        const saved = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Record<string, unknown>;
        for (const key of ["alwaysOnTop", "cursorBuddyEnabled", "autoClickEnabled", "memoryEnabled", "privateSession"] as const) {
          if (typeof saved[key] === "boolean") this.data[key] = saved[key];
        }
      }
    } catch (error) {
      console.warn("[Neo] Ignoring invalid saved UX settings:", error instanceof Error ? error.message : error);
    }
    if (!this.data.nvidiaModel?.trim()) {
      this.data.nvidiaModel =
        neoConfig().vision.defaultModel || DEFAULT_VISION_MODEL;
    }
    if (!this.data.groqModel?.trim()) {
      this.data.groqModel = defaults.groqModel;
    }
    // Llama-4 Scout/Maverick were removed from free Groq vision — map to Qwen
    if (
      /llama-4-scout|llama-4-maverick/i.test(this.data.groqModel) ||
      this.data.groqModel.includes("does not exist")
    ) {
      this.data.groqModel = "qwen/qwen3.6-27b";
    }


    if (!this.data.cartesiaVoiceId?.trim()) {
      this.data.cartesiaVoiceId = DEFAULT_CARTESIA_FEMALE_VOICE_ID;
    }
    if (!this.data.cartesiaModelId?.trim()) {
      this.data.cartesiaModelId = "sonic-3.5";
    }

    const hasNvidia = !!this.data.nvidiaNimApiKey?.trim();
    const hasGroq = !!this.data.groqApiKey?.trim();
    if (!hasNvidia && !hasGroq) {
      console.warn(
        "[Neo] Local VLM is not configured; screen reasoning needs local model paths or an explicit cloud provider"
      );
    }
  }

  get<K extends keyof SettingsSchema>(
    key: K,
    fallback?: SettingsSchema[K]
  ): SettingsSchema[K] {
    const val = this.data[key];
    if (val === undefined && fallback !== undefined) return fallback;
    return val;
  }

  /**
   * UI must not write secrets. Env-only keys update in-memory only
   * (e.g. runtime model fallback); edit `.env` + restart for permanent changes.
   */
  set<K extends keyof SettingsSchema>(key: K, value: SettingsSchema[K]): void {
    if (ENV_ONLY_KEYS.includes(key)) {
      this.data[key] = value;
      return;
    }
    this.data[key] = value;
    this.saveUxFlags();
  }

  getMigrationStatus(): SettingsMigrationStatus | null { return this.migration; }
  cleanupLegacyData(): boolean { return this.migration ? cleanupMigratedLegacyData(this.migration) : false; }

  getAll(): SettingsSchema {
    // Never expose raw keys to renderer (UI does not need them)
    return {
      ...this.data,
      nvidiaNimApiKey: this.data.nvidiaNimApiKey ? "••••••••" : "",
      groqApiKey: this.data.groqApiKey ? "••••••••" : "",
      openaiApiKey: this.data.openaiApiKey ? "••••••••" : "",
      assemblyaiApiKey: this.data.assemblyaiApiKey ? "••••••••" : "",
      elevenlabsApiKey: this.data.elevenlabsApiKey ? "••••••••" : "",
      cartesiaApiKey: this.data.cartesiaApiKey ? "••••••••" : "",
    };
  }

  /** True values for main-process services (not redacted). */
  getSecret<K extends keyof SettingsSchema>(key: K): SettingsSchema[K] {
    return this.data[key];
  }

  isConfigured(): boolean {
    return (
      !!this.data.nvidiaNimApiKey?.trim() || !!this.data.groqApiKey?.trim()
    );
  }

  isHipaaMode(): boolean {
    return this.get("hipaaMode");
  }

  envFilePath(): string {
    return this.envPath;
  }

  private saveUxFlags(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const ux = {
        alwaysOnTop: this.data.alwaysOnTop,
        cursorBuddyEnabled: this.data.cursorBuddyEnabled,
        autoClickEnabled: this.data.autoClickEnabled,
        memoryEnabled: this.data.memoryEnabled,
        privateSession: this.data.privateSession,
      };
      fs.writeFileSync(this.filePath, JSON.stringify(ux, null, 2));
    } catch {
      /* ignore */
    }
  }
}
