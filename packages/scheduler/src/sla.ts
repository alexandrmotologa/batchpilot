export interface SlaEvaluation {
  shouldSpillover: boolean;
  drainHorizonMs: number;
  remainingSlaMs: number;
  projectedFinishMs: number;
  sustainableItemsPerSec: number;
}

/**
 * Computes sustainable Lane B synchronous fast-lane throughput (items/sec):
 * v_sync = min(RPM / 60, TPM / (avgTokensPerItem * 60))
 */
export function computeSustainableSyncRate(
  rpm: number,
  tpm: number,
  avgTokensPerItem: number
): number {
  const safeAvgTokens = Math.max(1, avgTokensPerItem);
  const byRpm = Math.max(0.1, rpm / 60);
  const byTpm = Math.max(0.1, tpm / (safeAvgTokens * 60));
  return Math.min(byRpm, byTpm);
}

/**
 * Evaluates the SLA Spillover Control Law:
 * T_drain(t) = (R_pending(t) / v_sync) * (1 + kappa_safety)
 * Trigger spillover whenever t + T_drain(t) >= T_deadline.
 */
export function evaluateSlaSpillover(params: {
  nowMs: number;
  deadlineAtMs: number;
  pendingCount: number;
  syncItemsPerSec: number;
  safetyFactorKappa: number;
}): SlaEvaluation {
  const safeRate = Math.max(0.05, params.syncItemsPerSec);
  const drainHorizonSec =
    (Math.max(0, params.pendingCount) / safeRate) * (1 + Math.max(0, params.safetyFactorKappa));
  const drainHorizonMs = Math.ceil(drainHorizonSec * 1000);
  const remainingSlaMs = params.deadlineAtMs - params.nowMs;
  const projectedFinishMs = params.nowMs + drainHorizonMs;

  return {
    shouldSpillover: params.pendingCount > 0 && projectedFinishMs >= params.deadlineAtMs,
    drainHorizonMs,
    remainingSlaMs,
    projectedFinishMs,
    sustainableItemsPerSec: safeRate,
  };
}
