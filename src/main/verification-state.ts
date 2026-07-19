export interface VerificationState {
  updatedAt: number;
  traceId: string | null;
  dryRun: boolean;
  stepThrough: boolean;
  stepThroughWaiting: boolean;
  stage: string;
  transcript: string;
  intent: string;
  plan: string[];
  activeTool: string;
  loopCount: number;
  foregroundHwnd: string | null;
  targetSignature: string | null;
  targetScore: number | null;
  vlmUsed: boolean;
  coordinateActionAllowed: boolean;
  plannedPostcondition: string;
  verificationResult: string;
  sessionId: string | null;
  sttModel: string;
  sttLatencyMs: number | null;
  ttsState: string;
  selectedMicrophone: string;
  waveformLevel: number;
  vadState: string;
  rawDurationMs: number | null;
  processedDurationMs: number | null;
  error: string | null;
}

const state: VerificationState = {
  updatedAt: Date.now(), traceId: null, dryRun: false, stepThrough: false, stepThroughWaiting: false, stage: "idle", transcript: "",
  intent: "", plan: [], activeTool: "", loopCount: 0, foregroundHwnd: null,
  targetSignature: null, targetScore: null, vlmUsed: false, coordinateActionAllowed: false,
  plannedPostcondition: "", verificationResult: "", sessionId: null, sttModel: "",
  sttLatencyMs: null, ttsState: "idle", selectedMicrophone: "default",
  waveformLevel: 0, vadState: "unknown", rawDurationMs: null, processedDurationMs: null,
  error: null,
};

export function updateVerificationState(patch: Partial<VerificationState>): void {
  Object.assign(state, patch, { updatedAt: Date.now() });
}

export function verificationSnapshot(): VerificationState {
  return { ...state, plan: [...state.plan] };
}
