import { getJson } from '../lib/core-client.js';
import { createRuntimeSelector } from './runtime-selection.js';
import { terminalRuntimesFromAuthorityStatus } from '../../packages/runtime-protocol/src/candidates.js';

export { normalizeTerminalRuntime, terminalRuntimesFromAuthorityStatus } from '../../packages/runtime-protocol/src/candidates.js';

/**
 * Production registry adapter for the existing terminal_* authority.
 * No parallel runtime tables or provider-specific inventory are introduced.
 */
export function createTerminalRuntimeRegistry(options = {}) {
  const loader = options.getJsonImpl || getJson;
  return async function listRuntimes(context = {}) {
    const requestOptions = {
      env: options.env || context.env || process.env,
      home: options.home || context.home,
      explicit: options.token || context.token || '',
      fetchImpl: options.fetchImpl || context.fetchImpl,
    };
    const [instances, connections] = await Promise.all([
      loader('/api/terminal/instances', requestOptions),
      loader('/api/terminal/connections', requestOptions),
    ]);
    return terminalRuntimesFromAuthorityStatus({
      instances: instances?.instances || [],
      connections: connections?.connections || [],
    });
  };
}

/** Ready-to-use ACP selector backed by the authenticated terminal_* registry. */
export function createTerminalRuntimeSelector(options = {}) {
  return createRuntimeSelector({ listRuntimes: createTerminalRuntimeRegistry(options) });
}
