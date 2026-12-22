/**
 * Portable, deterministic tool-round policy. Shared by SDK agent runners and
 * UI tool consumers; no Node, environment, I/O, provider, or host dependencies.
 */

export const RUN_MODE_BUDGETS = Object.freeze({ quick: 8, interactive: 32, agent: 128, long: 512 });
export const DEFAULT_NO_PROGRESS_LIMIT = 4;

/** @param {{runMode?: string, maxToolRounds?: number, maxNoProgressRounds?: number}} [options] */
export function resolveToolRoundBudget(options = {}) {
  const mode = options.runMode ?? 'quick';
  const modeBudget = Object.hasOwn(RUN_MODE_BUDGETS, mode)
    ? RUN_MODE_BUDGETS[/** @type {keyof typeof RUN_MODE_BUDGETS} */ (mode)]
    : RUN_MODE_BUDGETS.quick;
  return Object.freeze({
    maxToolRounds: typeof options.maxToolRounds === 'number' && Number.isInteger(options.maxToolRounds) && options.maxToolRounds > 0
      ? options.maxToolRounds : modeBudget,
    maxNoProgressRounds: typeof options.maxNoProgressRounds === 'number' && Number.isInteger(options.maxNoProgressRounds) && options.maxNoProgressRounds > 0
      ? options.maxNoProgressRounds : DEFAULT_NO_PROGRESS_LIMIT,
  });
}

/**
 * Call beginRound only when a provider requests tools (not for a terminal
 * text response). A final answer after the last permitted round is valid.
 * A request for another tool round is not successful completion.
 * @param {{runMode?: string, maxToolRounds?: number, maxNoProgressRounds?: number}} [options]
 */
export function createToolRoundGuard(options = {}) {
  const { maxToolRounds, maxNoProgressRounds } = resolveToolRoundBudget(options);
  let rounds = 0;
  /** @type {string|null} */
  let lastSignature = null;
  let repeated = 0;
  return Object.freeze({
    maxToolRounds,
    maxNoProgressRounds,
    get rounds() { return rounds; },
    beginRound() {
      if (rounds >= maxToolRounds) throw new Error(`tool_round_limit_exceeded:${maxToolRounds}`);
      rounds += 1;
      return rounds;
    },
    /** @param {string} signature */
    observeRoundSignature(signature) {
      repeated = signature && signature === lastSignature ? repeated + 1 : 0;
      lastSignature = signature;
      if (repeated >= maxNoProgressRounds) {
        throw new Error(`no_progress_detected:${repeated + 1}`);
      }
    },
  });
}
