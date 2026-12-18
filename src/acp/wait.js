import { EXECUTION_TIMEOUTS } from '../../packages/runtime-protocol/src/timeouts.js';

/** Run statuses after which the ACP control plane will not advance a run. */
export const ACP_TERMINAL_RUN_STATUSES = Object.freeze(
  new Set(['completed', 'failed', 'cancelled', 'timed_out', 'partial']),
);

/**
 * Poll an ACP control client until a run reaches a terminal status. Works with
 * any control client exposing getRun (and optionally receipt). Default budgets
 * come from runtime-protocol EXECUTION_TIMEOUTS; this adds no run state.
 */
export async function waitForRun(control, runId, {
  maxAttempts = EXECUTION_TIMEOUTS.runWaitAttempts,
  intervalMs = EXECUTION_TIMEOUTS.runWaitIntervalMs,
  signal,
} = {}) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal?.aborted) throw Object.assign(new Error('sam_run_wait_cancelled'), { code: 'sam_run_wait_cancelled' });
    const state = await control.getRun(runId);
    if (state && ACP_TERMINAL_RUN_STATUSES.has(state.status)) {
      const receipt = typeof control.receipt === 'function' ? await control.receipt(runId) : null;
      return { id: runId, status: state.status, run: state, receipt };
    }
    if (attempt + 1 < maxAttempts) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw Object.assign(new Error('sam_run_wait_timeout'), { code: 'sam_run_wait_timeout' });
}
