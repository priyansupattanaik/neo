/**
 * Compatibility shim — multi-step desktop execution is Agency runtime now.
 * Prefer: import { runAgencyAgent } from "./agency/runtime"
 */
export {
  planStepsToTools,
  runAgencyAgent as runReactAgent,
  formatAgencyAnswer as formatReactAnswer,
  observationStateHash,
  actionKey,
  agencyOverallOk as reactOverallOk,
  verifyToolPostcondition,
  type AgencyStepLog as ReactStepLog,
  type AgencyResult as ReactResult,
  type AgencyRunOptions as ReactOptions,
} from "./agency/runtime";

export { loopStopReason } from "./agency/compat";
