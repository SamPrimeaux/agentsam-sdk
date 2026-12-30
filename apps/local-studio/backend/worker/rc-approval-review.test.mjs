import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForApprovalDecision, reviewableTerminalCommand } from './rc-approval-review.js';

test('approval recorded while notifying is immediately observed', async () => {
  let reads = 0;
  const result = await waitForApprovalDecision({read: async () => {reads++; return {status:'approved'};}});
  assert.equal(result.status,'approved'); assert.equal(reads,1);
});
test('pending call observes a later decision; no new approval is issued', async () => {
  const states = ['pending','approved']; let reads=0;
  const result = await waitForApprovalDecision({read: async () => ({status:states[reads++]}),maxWaitMs:100,sleep:async()=>{}});
  assert.equal(result.status,'approved'); assert.equal(reads,2);
});
test('denial is returned without waiting or accepting as authorization', async () => {
  const result = await waitForApprovalDecision({read:async()=>({status:'denied'}),maxWaitMs:100});
  assert.equal(result.status,'denied');
});
test('zero budget reconciles persisted state once without background polling', async () => {
  let reads=0; const result = await waitForApprovalDecision({read:async()=>{reads++;return {status:'pending'};}});
  assert.equal(result.status,'pending'); assert.equal(reads,1);
});
test('command preview shows simple inspection but does not persist arbitrary credentials', () => {
  const safe='pwd; git rev-parse --show-toplevel; git status -sb; git worktree list --porcelain';
  assert.equal(reviewableTerminalCommand(safe),safe);
  for (const command of ['git status; curl -H "Authorization: secret" https://host','pwd && cat /secret','pwd; echo secret','git rev-parse TOP_SECRET','git status # secret','git status\npwd']) assert.equal(reviewableTerminalCommand(command),null);
});
