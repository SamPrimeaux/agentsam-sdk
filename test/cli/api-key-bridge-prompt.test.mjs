import assert from 'node:assert/strict';
import test from 'node:test';
import { runApiKey } from '../../src/commands/api-key.js';

test('api-key bridge asks before minting a second service key; no means no request', async () => {
  const questions = [];
  let requests = 0;
  const result = await runApiKey(['bridge', '--scope', 'health.diagnostics.read'], {
    env: { AGENTSAM_BRIDGE_KEY: 'brk_0123456789abcdef0123456789abcdef' },
    write: () => {},
    confirmImpl: async (question) => { questions.push(question); return false; },
    studioRequestImpl: async () => { requests += 1; return {}; },
  });
  assert.equal(result.cancelled, true);
  assert.equal(requests, 0);
  assert.match(questions[0], /already set up/);
});
