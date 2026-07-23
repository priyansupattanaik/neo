/**
 * Central Neo configuration — all tunables live here.
 * Override via environment variables (no scattered magic numbers).
 */

function envStr(name: string, fallback: string): string {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : fallback;
}

function envNum(name: string, fallback: number): number {
  const v = process.env[name];
  if (v == null || v.trim() === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Invalid configuration ${name}: expected a finite number`);
  return n;
}

function envNumRange(name: string, fallback: number, min: number, max: number, integer = false): number {
  const value = envNum(name, fallback);
  if (value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`Invalid configuration ${name}: expected ${integer ? "an integer " : ""}between ${min} and ${max}`);
  }
  return value;
}

function envEnum<const T extends readonly string[]>(name: string, fallback: T[number], allowed: T): T[number] {
  const value = envStr(name, fallback);
  if (!allowed.includes(value as T[number])) throw new Error(`Invalid configuration ${name}: expected one of ${allowed.join(", ")}`);
  return value as T[number];
}
function envBool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v == null || v.trim() === "") return fallback;
  if (/^(1|true|yes|on)$/i.test(v.trim())) return true;
  if (/^(0|false|no|off)$/i.test(v.trim())) return false;
  throw new Error(`Invalid configuration ${name}: expected true or false`);
}

/** Lazy-loaded so dotenv can run first in main. */
export function neoConfig() {
  return {
    buildId: envStr("NEO_BUILD_ID", "neo-v27-forward-mark"),

    vision: {
      maxImageDimension: envNumRange("NEO_MAX_IMAGE_DIM", 1280, 320, 4096, true),
      jpegQuality: envNumRange("NEO_JPEG_QUALITY", 82, 1, 100, true),
      // Must be a vision-language model on build.nvidia.com (same NIM API)
      defaultModel: envStr(
        "NEO_VISION_MODEL",
        envStr("NVIDIA_MODEL", "nvidia/llama-3.1-nemotron-nano-vl-8b-v1")
      ),
      /** Reject free VL points below this confidence (0–1). */
      minPointConfidence: envNumRange("NEO_MIN_POINT_CONF", 0.65, 0, 1),
      minUnrefinedConfidence: envNumRange("NEO_MIN_UNREFINED_CONF", 0.78, 0, 1),
      /**
       * Prefer UIA for clicks (accurate). Default false: vision may refine/act
       * if UIA has no match (teaching / point at unlabeled UI).
       * Set NEO_UIA_ONLY_ACTIONS=true to never use free VL pixels for clicks.
       */
      uiaOnlyActions: envBool("NEO_UIA_ONLY_ACTIONS", true),
      /** Always attach screenshots for describe / find (vision path). */
      alwaysCaptureForDescribe: envBool("NEO_VISION_DESCRIBE", true),
      refineCropSizes: parseNumList(
        process.env.NEO_REFINE_CROPS,
        [320, 480]
      ),
    },

    uia: {
      maxElements: envNumRange("NEO_UIA_MAX_ELEMENTS", 160, 10, 1000, true),
      /** Local catalog match score thresholds */
      fastMatchScore: envNum("NEO_UIA_FAST_SCORE", 22),
      acceptMatchScore: envNum("NEO_UIA_ACCEPT_SCORE", 16),
      clickMatchScore: envNum("NEO_UIA_CLICK_SCORE", 14),
    },

    cursor: {
      buddyEnabledDefault: envBool("NEO_CURSOR_BUDDY", true),
      // Tight window — only the triangle (no room for a "pad" beside pointer)
      width: envNum("NEO_BUDDY_W", 32),
      height: envNum("NEO_BUDDY_H", 32),
      /** Slight offset so tip sits just off the native cursor tip */
      offsetX: envNum("NEO_BUDDY_OFFSET_X", 12),
      offsetY: envNum("NEO_BUDDY_OFFSET_Y", 4),
      /** Poll interval while cursor is moving (ms). */
      followMs: envNum("NEO_CURSOR_FOLLOW_MS", 16),
      /** Slower poll while cursor is idle (ms) — saves CPU, still snappy. */
      followIdleMs: envNum("NEO_CURSOR_FOLLOW_IDLE_MS", 48),
      /** Re-assert always-on-top every N ticks. */
      promoteEveryTicks: envNum("NEO_CURSOR_PROMOTE_TICKS", 40),
      /** Min pixel delta before calling setBounds (reduces flicker). */
      moveEpsilon: envNum("NEO_CURSOR_MOVE_EPS", 1),
    },

    mouse: {
      // Snappy pointer — lower latency feel
      minDurationMs: envNum("NEO_MOUSE_MIN_MS", 50),
      maxDurationMs: envNum("NEO_MOUSE_MAX_MS", 280),
      minSteps: envNum("NEO_MOUSE_MIN_STEPS", 6),
      maxSteps: envNum("NEO_MOUSE_MAX_STEPS", 24),
    },

    memory: {
      enabled: envBool("NEO_MEMORY_ENABLED", true),
      recentTurns: envNumRange("NEO_MEMORY_RECENT_TURNS", 48, 1, 200, true),
      tokenBudget: envNumRange("NEO_MEMORY_TOKEN_BUDGET", 24000, 1000, 100000, true),
      privateSession: envBool("NEO_PRIVATE_SESSION", false),
      /** Past hits from FTS semantic search injected into each turn */
      searchLimit: envNumRange("NEO_MEMORY_SEARCH_LIMIT", 12, 0, 50, true),
    },

    history: {
      maxConversationTurns: envNumRange("NEO_MEMORY_RECENT_TURNS", 48, 1, 200, true),
      maxEntityMemory: envNum("NEO_MAX_ENTITIES", 12),
    },

    /** ReAct agent loop (multi-step desktop autonomy) */
    react: {
      enabled: envBool("NEO_REACT", true),
      dryRun: envBool("NEO_AGENT_DRY_RUN", false),
      stepThrough: envBool("NEO_AGENT_STEP_THROUGH", false),
      maxSteps: envNumRange("NEO_REACT_MAX_STEPS", 10, 1, 10, true),
      /** Use LLM to pick next tool when heuristic stuck (needs API key). */
      llmReplan: envBool("NEO_REACT_LLM", true),
      /** Paid/cloud replanning is opt-in; local planner remains preferred. */
      cloudReplan: envBool("NEO_REACT_CLOUD_LLM", false),
    },

    whisper: {
      modelFile: envStr("WHISPER_MODEL", "ggml-base.bin"),
      timeoutMs: envNum("WHISPER_TIMEOUT_MS", 45_000),
    },

    localAudio: {
      sttMode: envEnum("NEO_STT_MODE", "local", ["local", "external"] as const),
      sttProfile: envEnum("NEO_STT_PROFILE", "english-balanced", ["english-balanced", "multilingual", "maximum-accuracy", "low-resource"] as const),
      sttEngine: envEnum("NEO_STT_ENGINE", "faster-whisper", ["faster-whisper"] as const),
      sttModel: envStr("NEO_STT_MODEL", "distil-whisper/distil-large-v3.5-ct2"),
      sttDevice: envEnum("NEO_STT_DEVICE", "cpu", ["cpu"] as const),
      sttComputeType: envEnum("NEO_STT_COMPUTE_TYPE", "int8", ["int8", "float32"] as const),
      sttBeamSize: envNumRange("NEO_STT_BEAM_SIZE", 5, 1, 10, true),
      sttPreRollMs: envNumRange("NEO_STT_PRE_ROLL_MS", 500, 0, 5000, true),
      sttPostRollMs: envNumRange("NEO_STT_POST_ROLL_MS", 700, 0, 5000, true),
      sttMaxUtteranceMs: envNumRange("NEO_STT_MAX_UTTERANCE_MS", 300000, 1000, 900000, true),
      vadEnabled: envBool("NEO_VAD_ENABLED", true),
      vadThreshold: envNumRange("NEO_VAD_THRESHOLD", 0.5, 0.05, 0.95),
      vadMinSpeechMs: envNumRange("NEO_VAD_MIN_SPEECH_MS", 180, 30, 5000, true),
      vadMinSilenceMs: envNumRange("NEO_VAD_MIN_SILENCE_MS", 550, 30, 10000, true),
      ttsMode: envEnum("NEO_TTS_MODE", "external", ["local", "external"] as const),
      /** Must match settings.ts TTS providers */
      ttsProvider: envEnum("NEO_TTS_PROVIDER", "fish", ["fish", "fish-audio", "kokoro", "sapi", "local", "cartesia"] as const),
      ttsFallback: envEnum("NEO_TTS_FALLBACK", "sapi", ["sapi", "kokoro", "local"] as const),
    },

    localModels: {
      plannerMode: envEnum("NEO_PLANNER_MODE", "local", ["local", "disabled"] as const),
      plannerModel: envStr("NEO_PLANNER_MODEL", ""),
      plannerQuant: envEnum("NEO_PLANNER_QUANT", "Q4_K_M", ["Q4_K_M"] as const),
      plannerBackend: envEnum("NEO_PLANNER_BACKEND", "cpu", ["auto", "cpu", "vulkan", "sycl"] as const),
      plannerPort: envNumRange("NEO_PLANNER_PORT", 18081, 1024, 65535, true),
      visionMode: envEnum("NEO_VISION_MODE", "local-fallback", ["local-fallback", "disabled"] as const),
      visionModel: envStr("NEO_VLM_MODEL", ""),
      visionQuant: envEnum("NEO_VISION_QUANT", "Q4_K_M", ["Q4_K_M"] as const),
      visionBackend: envEnum("NEO_VISION_BACKEND", "cpu", ["auto", "cpu", "vulkan", "sycl"] as const),
      visionPort: envNumRange("NEO_VLM_PORT", 18082, 1024, 65535, true),
    },
    privacy: { externalHistory: envBool("NEO_EXTERNAL_HISTORY", false) },
    nativeCore: { enabled: envBool("NEO_NATIVE_CORE", true) },

    diagnostics: {
      audioEnabled: envBool("NEO_AUDIO_DEBUG", false),
      retentionDays: envNumRange("NEO_DIAGNOSTICS_RETENTION_DAYS", 3, 1, 90, true),
    },

    /**
     * Circle-explain gesture — must not share PTT chords.
     * Default: hold Alt alone (0x12). PTT stays Ctrl+Shift+Space.
     * Solo mode ignores the modifier when Shift/Ctrl are also held.
     */
    circleExplain: {
      enabled: envBool("NEO_CIRCLE_EXPLAIN", true),
      /**
       * Hold-key for circle (Windows VK).
       * 0x12 = Alt (default, no clash with Ctrl+Shift PTT)
       * 0x11 = Ctrl (only if requireSolo=true so Ctrl+Shift is ignored)
       * 0x14 = CapsLock
       */
      modifierVk: envNum("NEO_CIRCLE_VK", 0x12),
      /** Only arm when modifier is held WITHOUT blocked keys (default true). */
      requireSolo: envBool("NEO_CIRCLE_REQUIRE_SOLO", true),
      /**
       * Extra VKs that cancel circle when held with the modifier.
       * Comma list, e.g. "16,17" = Shift,Ctrl. Empty = smart defaults.
       */
      blockVks: parseVkList(process.env.NEO_CIRCLE_BLOCK_VKS),
      pollMs: envNum("NEO_CIRCLE_POLL_MS", 16),
      minPathLength: envNum("NEO_CIRCLE_MIN_PATH", 36),
      minBoxSize: envNum("NEO_CIRCLE_MIN_BOX", 22),
      maxPoints: envNum("NEO_CIRCLE_MAX_POINTS", 400),
      trailFadeMs: envNum("NEO_TRAIL_FADE_MS", 1100),
      trailColor: envStr("NEO_TRAIL_COLOR", "#3b82f6"),
      trailWidth: envNum("NEO_TRAIL_WIDTH", 5),
    },
  };
}

function parseVkList(raw: string | undefined): number[] {
  if (!raw?.trim()) return [];
  return raw
    .split(/[,\s]+/)
    .map((s) => parseInt(s, 10))
    .filter((n) => Number.isFinite(n) && n > 0);
}

export type NeoConfig = ReturnType<typeof neoConfig>;

function parseNumList(raw: string | undefined, fallback: number[]): number[] {
  if (!raw?.trim()) return fallback;
  const parts = raw
    .split(/[,\s]+/)
    .map((s) => Number(s))
    .filter((n) => Number.isFinite(n) && n > 0);
  return parts.length ? parts : fallback;
}
