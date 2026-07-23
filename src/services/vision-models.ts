/**
 * Vision-capable models on NVIDIA Try NIM
 * (https://build.nvidia.com / integrate.api.nvidia.com/v1)
 *
 * Same OpenAI-compatible chat/completions API; model id is the only change.
 * Prefer free-endpoint VLMs for Neo screen understanding.
 */

export interface VisionModelInfo {
  /** Exact model id for the API `model` field */
  id: string;
  /** UI label */
  label: string;
  /** Short note for settings */
  note?: string;
  recommended?: boolean;
}

/**
 * Curated list known to accept image_url in chat completions on the NIM catalog.
 * Order = fallback preference if primary returns model-not-found.
 */
export const NIM_VISION_MODELS: VisionModelInfo[] = [
  {
    id: "nvidia/llama-3.1-nemotron-nano-vl-8b-v1",
    label: "Nemotron Nano VL 8B",
    note: "Fast free VL — good default for screen Q&A",
    recommended: true,
  },
  {
    id: "nvidia/nemotron-nano-12b-v2-vl",
    label: "Nemotron Nano 12B VL",
    note: "Stronger multi-image / UI understanding",
  },
  {
    id: "meta/llama-3.2-11b-vision-instruct",
    label: "Llama 3.2 11B Vision",
    note: "Meta VL on NIM free endpoint",
  },
  {
    id: "meta/llama-3.2-90b-vision-instruct",
    label: "Llama 3.2 90B Vision",
    note: "Higher quality, slower / more credits",
  },
  {
    id: "meta/llama-4-maverick-17b-128e-instruct",
    label: "Llama 4 Maverick 17B",
    note: "Multimodal MoE — good reasoning on screens",
  },
  {
    id: "google/gemma-3n-e4b-it",
    label: "Gemma 3n E4B",
    note: "Edge multimodal (text + image)",
  },
  {
    id: "nvidia/cosmos-reason2-8b",
    label: "Cosmos Reason2 8B",
    note: "VLM for visual structured reasoning",
  },
  {
    id: "mistralai/mistral-small-3.1-24b-instruct-2503",
    label: "Mistral Small 3.1 24B (if available)",
    note: "Multimodal instruct — may vary by catalog",
  },
];

export const DEFAULT_VISION_MODEL =
  process.env.NEO_VISION_MODEL?.trim() ||
  process.env.NVIDIA_MODEL?.trim() ||
  "nvidia/llama-3.1-nemotron-nano-vl-8b-v1";

/** Groq OpenAI-compatible base (https://console.groq.com/docs/vision) */
export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
export const NIM_BASE_URL = "https://integrate.api.nvidia.com/v1";

/**
 * Groq vision-capable models (image_url in chat completions).
 * See https://console.groq.com/docs/vision
 */
export const GROQ_VISION_MODELS: VisionModelInfo[] = [
  {
    id: "qwen/qwen3.6-27b",
    label: "Qwen 3.6 27B (Groq · vision)",
    note: "Current Groq multimodal default",
    recommended: true,
  },
  {
    id: "meta-llama/llama-4-scout-17b-16e-instruct",
    label: "Llama 4 Scout 17B (Groq)",
    note: "May be deprecated on free tier",
  },
  {
    id: "meta-llama/llama-4-maverick-17b-128e-instruct",
    label: "Llama 4 Maverick 17B (Groq)",
    note: "May be deprecated on free tier",
  },
];

export const DEFAULT_GROQ_VISION_MODEL =
  process.env.GROQ_VISION_MODEL?.trim() ||
  process.env.GROQ_MODEL?.trim() ||
  "qwen/qwen3.6-27b";

/** Models to try if the configured one is missing / not vision-capable (NVIDIA). */
export function visionFallbackChain(primary?: string): string[] {
  const p = (primary || DEFAULT_VISION_MODEL).trim();
  const rest = NIM_VISION_MODELS.map((m) => m.id).filter((id) => id !== p);
  return [p, ...rest];
}

export function groqVisionFallbackChain(primary?: string): string[] {
  const p = (primary || DEFAULT_GROQ_VISION_MODEL).trim();
  const rest = GROQ_VISION_MODELS.map((m) => m.id).filter((id) => id !== p);
  return [p, ...rest];
}

export function isKnownVisionModel(id: string): boolean {
  const t = (id || "").toLowerCase();
  if (!t) return false;
  if (NIM_VISION_MODELS.some((m) => m.id.toLowerCase() === t)) return true;
  if (GROQ_VISION_MODELS.some((m) => m.id.toLowerCase() === t)) return true;
  // Heuristic for custom catalog ids
  return /vl|vision|omni|multimodal|gemma-3|llama-3\.2-1[19]|llama-4|cosmos-reason|nemotron.*vl|scout|maverick/i.test(
    t
  );
}

export function warnIfProbablyTextOnly(id: string): string | null {
  if (isKnownVisionModel(id)) return null;
  if (/instruct|chat|code|reasoning/i.test(id) && !/vl|vision|omni|scout|maverick/i.test(id)) {
    return `Model “${id}” looks text-only. Use a VL model (NVIDIA build.nvidia.com or Groq Llama 4 Scout/Maverick).`;
  }
  return null;
}

export type AiProviderMode = "auto" | "nvidia" | "groq";

export interface VisionBackend {
  name: "nvidia" | "groq";
  baseUrl: string;
  apiKey: string;
  models: string[];
  /** Settings key to persist a working model id */
  modelSettingKey: "nvidiaModel" | "groqModel";
}
