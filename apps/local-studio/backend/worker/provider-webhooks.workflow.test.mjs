import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { workflowHookAdapter } from './provider-webhook-consumers.js';

function envWith(rows) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE agentsam_hook (id TEXT, account_id TEXT, user_id TEXT)');
  for (const r of rows) db.prepare('INSERT INTO agentsam_hook VALUES (?,?,?)').run(r.id, r.account_id, r.user_id);
  return { DB: { prepare: sql => { const st = db.prepare(sql); return { bind: (...a) => ({ first: async () => st.get(...a) ?? null }) }; } } };
}

test('workflow hook runs as the hook creator principal with the webhook payload intact', async () => {
  const env = envWith([{ id: 'hk1', account_id: 'acct', user_id: 'agent_principal' }]);
  let seen;
  const adapter = workflowHookAdapter(env, 'acct', async (e, args, loadGraph) => { seen = { args, loadGraph }; return { metadata: { workflow_run_id: 'wrun_x' } }; }, 'LOADER');
  const out = await adapter({ hook: { id: 'hk1' }, invocation: { metadata: { account_id: 'acct' } }, payload: { a: 1 } });
  assert.equal(out.metadata.workflow_run_id, 'wrun_x');
  assert.equal(seen.args.invocation.metadata.actor_user_id, 'agent_principal');
  assert.equal(seen.args.invocation.metadata.account_id, 'acct');
  assert.deepEqual(seen.args.payload, { a: 1 });
  assert.equal(seen.loadGraph, 'LOADER');
});

test('hook from another account or without an owner never starts a workflow', async () => {
  const env = envWith([{ id: 'hk1', account_id: 'other', user_id: 'u' }, { id: 'hk2', account_id: 'acct', user_id: '' }]);
  let started = false;
  const adapter = workflowHookAdapter(env, 'acct', async () => { started = true; });
  await assert.rejects(adapter({ hook: { id: 'hk1' } }), /hook_owner_unresolved/);
  await assert.rejects(adapter({ hook: { id: 'hk2' } }), /hook_owner_unresolved/);
  assert.equal(started, false);
});
