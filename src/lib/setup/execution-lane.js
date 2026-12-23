/** Shared execution-lane vocabulary for every CLI surface that places work.
 *
 * `agentsam rc`, `agentsam setup runtime`, and `agentsam remote` all accept
 * `--lane local|remote|sandbox` with `--substrate host|vm|container|sandbox`.
 * The validation lives here once so the three commands cannot drift apart;
 * each caller keeps its own subject word in the error text.
 */
import { usageError } from '../../errors/index.js';

export const EXECUTION_LANES = Object.freeze(['local', 'remote', 'sandbox']);
export const EXECUTION_SUBSTRATES = Object.freeze(['host', 'vm', 'container', 'sandbox']);

const LANE_WORDS = 'local, remote, or sandbox';
const SUBSTRATE_WORDS = 'host, vm, container, or sandbox';

/**
 * @param {{ lane?: string, substrate?: string }} values
 * @param {{ command: string, subject?: string, requireLane?: boolean, checkSandboxSubstrate?: boolean }} options
 */
export function assertExecutionLane(values = {}, options = {}) {
  const { command, subject = 'execution', requireLane = true, checkSandboxSubstrate = true } = options;
  const { lane = '', substrate = 'host' } = values;
  if (lane && !EXECUTION_LANES.includes(lane)) {
    throw usageError(`${subject} lane must be ${LANE_WORDS}`, { command });
  }
  if (!lane && requireLane) {
    throw usageError(`${subject} lane must be ${LANE_WORDS}`, { command });
  }
  if (!EXECUTION_SUBSTRATES.includes(substrate)) {
    throw usageError(`${subject} substrate must be ${SUBSTRATE_WORDS}`, { command });
  }
  if (checkSandboxSubstrate && lane === 'sandbox' && substrate === 'host') {
    throw usageError('Sandbox execution requires a container, VM, or sandbox substrate.', { command });
  }
  return { lane, substrate };
}
