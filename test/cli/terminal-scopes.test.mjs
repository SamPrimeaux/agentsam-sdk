import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TERMINAL_SCOPES,
  credentialHasScope,
  projectTerminalCapability,
} from '../../src/lib/terminal-scopes.js';

test('canonical terminal capabilities project to the supported execution lanes', () => {
  const result = projectTerminalCapability(['terminal.execute', 'terminal.manage', 'workspace.read']);
  assert.equal(result.available, true);
  assert.deepEqual(result.lanes, { local: true, remote: true, sandbox: true, enroll: true });
  assert.deepEqual(result.scopes, ['terminal.execute', 'terminal.manage']);
});

test('legacy lane scopes remain readable during credential migration', () => {
  const result = projectTerminalCapability(['terminal:exec:local', 'terminal:enroll']);
  assert.equal(result.available, true);
  assert.deepEqual(result.lanes, { local: true, remote: false, sandbox: false, enroll: true });
  assert.equal(credentialHasScope(['terminal:exec:*'], TERMINAL_SCOPES.LOCAL), true);
});

test('missing terminal authority recommends minting canonical registry scopes', () => {
  const result = projectTerminalCapability([]);
  assert.equal(result.available, false);
  assert.match(result.next, /terminal\.execute,terminal\.manage/);
  assert.match(result.next, /workspace\.read,workspace\.list,workspace\.stat/);
  assert.doesNotMatch(result.next, /terminal:exec:/);
});
