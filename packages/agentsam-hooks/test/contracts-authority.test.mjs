import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  AGENT_HOOK_RUNTIME_EVENTS,
  AGENT_HOOK_RUNTIME_FAILURE_MODES,
  AGENT_HOOK_RUNTIME_PERMISSION_DECISIONS,
  AGENT_HOOK_RUNTIME_ERROR_HANDLING_DECISIONS,
} from '@inneranimalmedia/agentsam-contracts/hooks';
import {
  HOOK_EVENTS,
  HOOK_FAILURE_MODES,
  PERMISSION_DECISIONS,
  ERROR_HANDLING_DECISIONS,
} from '../src/contracts.js';

test('lifecycle runtime consumes canonical contracts vocabulary without redefining enums', async () => {
  assert.equal(HOOK_EVENTS, AGENT_HOOK_RUNTIME_EVENTS);
  assert.equal(HOOK_FAILURE_MODES, AGENT_HOOK_RUNTIME_FAILURE_MODES);
  assert.equal(PERMISSION_DECISIONS, AGENT_HOOK_RUNTIME_PERMISSION_DECISIONS);
  assert.equal(ERROR_HANDLING_DECISIONS, AGENT_HOOK_RUNTIME_ERROR_HANDLING_DECISIONS);
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const contracts = JSON.parse(await readFile(new URL('../../agentsam-contracts/package.json', import.meta.url), 'utf8'));
  // Internal packages version independently: a caret range on the canonical
  // contracts version, not an exact pin.
  assert.equal(pkg.dependencies['@inneranimalmedia/agentsam-contracts'], `^${contracts.version}`);
});
