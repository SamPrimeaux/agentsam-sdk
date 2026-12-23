import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolRoundGuard, resolveToolRoundBudget } from '../../src/agent/tool-round-policy.js';

test('SDK policy preserves its existing named execution budgets', () => {
  for (const [runMode, maxToolRounds] of Object.entries({ quick: 8, interactive: 32, agent: 128, long: 512 })) {
    assert.equal(resolveToolRoundBudget({ runMode }).maxToolRounds, maxToolRounds);
  }
  assert.equal(resolveToolRoundBudget().maxToolRounds, 8);
  assert.equal(resolveToolRoundBudget({ runMode: 'constructor' }).maxToolRounds, 8);
});

test('explicit overrides are supported and invalid overrides fall back to policy', () => {
  assert.deepEqual(resolveToolRoundBudget({ runMode: 'agent', maxToolRounds: 2, maxNoProgressRounds: 3 }), {
    maxToolRounds: 2, maxNoProgressRounds: 3,
  });
  assert.equal(resolveToolRoundBudget({ maxToolRounds: -1 }).maxToolRounds, 8);
});

test('a terminal response immediately after the last permitted tool round is valid; an additional tool request is not', () => {
  const guard = createToolRoundGuard({ maxToolRounds: 2 });
  guard.beginRound();
  guard.observeRoundSignature('file_open:a');
  guard.beginRound();
  guard.observeRoundSignature('file_open:b');
  assert.equal(guard.rounds, 2);
  assert.throws(() => guard.beginRound(), /tool_round_limit_exceeded:2/);
  assert.equal(guard.rounds, 2);
});

test('agent execution can progress beyond the previous Studio five-round ceiling', () => {
  const guard = createToolRoundGuard({ runMode: 'agent' });
  for (let i = 0; i < 12; i++) {
    guard.beginRound();
    guard.observeRoundSignature('file_open:' + i);
  }
  assert.equal(guard.rounds, 12);
});

test('repeated tool requests stop for lack of progress rather than masquerading as completion', () => {
  const guard = createToolRoundGuard({ maxToolRounds: 128, maxNoProgressRounds: 2 });
  guard.beginRound();
  guard.observeRoundSignature('same');
  guard.beginRound();
  guard.observeRoundSignature('same');
  guard.beginRound();
  assert.throws(() => guard.observeRoundSignature('same'), /no_progress_detected:3/);
});

test('changing tool arguments resets the no-progress counter', () => {
  const guard = createToolRoundGuard({ maxNoProgressRounds: 1 });
  for (const signature of ['a', 'b', 'a', 'b']) {
    guard.beginRound();
    guard.observeRoundSignature(signature);
  }
  assert.equal(guard.rounds, 4);
});
