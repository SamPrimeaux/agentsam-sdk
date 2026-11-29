import assert from 'node:assert/strict';
import test from 'node:test';
import * as acp from '../../src/acp/index.js';

test('SDK ACP public surface exposes portable host, client, hooks execution, and runtime selection', () => {
  for (const name of [
    'DatabaseAgentControlClient',
    'LocalAgentControlClient',
    'HttpAgentControlClient',
    'createAgentControlClient',
    'createAuthorizedAgentControlClient',
    'createAgentControlHttpHandler',
    'createRootRun',
    'spawnChildRun',
    'reconcileParentAfterChildTerminal',
    'createAgentRunJobHandler',
    'selectRuntimeCandidate',
    'createRuntimeSelector',
    'normalizeTerminalRuntime',
    'terminalRuntimesFromAuthorityStatus',
    'createTerminalRuntimeRegistry',
    'createTerminalRuntimeSelector',
  ]) {
    assert.equal(typeof acp[name], 'function', name);
  }
});
