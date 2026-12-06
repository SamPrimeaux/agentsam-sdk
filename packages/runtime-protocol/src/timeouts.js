/** SDK-owned budgets. Transport deadlines are not durable job lifetimes. */
export const EXECUTION_TIMEOUTS = Object.freeze({
  connectMs: 15_000,
  discoveryMs: 30_000,
  healthMs: 8_000,
  mcpToolMs: 1_860_000,
  responseGraceMs: 60_000,
  workflowStepMs: 1_800_000,
  runWaitIntervalMs: 5_000,
  runWaitAttempts: 1_501,
  commandMs: 1_800_000,
  maxExecutionMs: 7_200_000,
  teardownMs: 3_000,
  leaseSeconds: 900,
});

export function boundedTimeoutMs(value, fallback = EXECUTION_TIMEOUTS.commandMs, max = EXECUTION_TIMEOUTS.maxExecutionMs) {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, max) : fallback;
}

export function mcpToolTimeoutMs(requestMs, executionMs) {
  const max = EXECUTION_TIMEOUTS.maxExecutionMs + EXECUTION_TIMEOUTS.responseGraceMs;
  const execution = boundedTimeoutMs(executionMs);
  return boundedTimeoutMs(requestMs, Math.max(EXECUTION_TIMEOUTS.mcpToolMs, execution + EXECUTION_TIMEOUTS.responseGraceMs), max);
}
