import { updateVerificationState } from "./verification-state";

let pending: { resolve: (allowed: boolean) => void; label: string } | null = null;

export function waitForStep(label: string): Promise<boolean> {
  if (pending) pending.resolve(false);
  updateVerificationState({ stage: "step-wait", activeTool: label, stepThroughWaiting: true });
  return new Promise(resolve => { pending = { resolve, label }; });
}

export function continueStep(): boolean {
  if (!pending) return false;
  const current = pending;
  pending = null;
  updateVerificationState({ stage: "acting", stepThroughWaiting: false });
  current.resolve(true);
  return true;
}

export function cancelStep(): boolean {
  if (!pending) return false;
  const current = pending;
  pending = null;
  updateVerificationState({ stage: "cancelled", stepThroughWaiting: false, verificationResult: `cancelled before ${current.label}` });
  current.resolve(false);
  return true;
}
