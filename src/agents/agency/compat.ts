/** Shared helpers kept for verify-react scripts. */
export function loopStopReason(
  failedAttempts: number,
  unchangedStates: number
): string | null {
  if (failedAttempts >= 2) return "same-action-limit";
  if (unchangedStates >= 2) return "unchanged-state-limit";
  return null;
}
