import test from 'node:test';
import assert from 'node:assert/strict';
import { runDeviceAction } from './device-actions.js';

function deps({ owner = 'acct_a' } = {}) {
  const calls = [];
  return {
    calls,
    makeRuntime: () => ({
      async select({ accountId }) {
        if (accountId !== owner) throw Object.assign(new Error('nope'), { code: 'runtime_connection_not_found' });
        return {};
      },
    }),
    makeBinding: () => ({
      async execute(args) { calls.push(args); return { ok: true, result: { exit_code: 0 } }; },
    }),
  };
}

test('runs a fixed command on the owned connection', async () => {
  const d = deps();
  const out = await runDeviceAction({}, 'acct_a', { connection_id: 'conn_1', action: 'goodnight', command: 'rm -rf /' }, d);
  assert.deepEqual(out, { ok: true, action: 'goodnight' });
  assert.match(d.calls[0].args.command, /displaysleepnow/);
  assert.doesNotMatch(d.calls[0].args.command, /rm -rf/);
});

test('another account cannot reach the machine', async () => {
  const d = deps();
  await assert.rejects(runDeviceAction({}, 'acct_user123', { connection_id: 'conn_1', action: 'mute' }, d));
  assert.equal(d.calls.length, 0);
});

test('unknown actions never execute', async () => {
  const d = deps();
  for (const action of ['shell', 'constructor', '']) {
    assert.equal((await runDeviceAction({}, 'acct_a', { connection_id: 'conn_1', action }, d)).error, 'input_invalid');
  }
  assert.equal(d.calls.length, 0);
});

test('controller denial occurs before executing any device action', async () => {
  const d=deps();d.authorizeTarget=async()=>{throw Object.assign(new Error('denied'),{code:'controller_pairing_required'});};
  await assert.rejects(runDeviceAction({},'acct_a',{connection_id:'conn_1',action:'mute'},d),{code:'controller_pairing_required'});
  assert.equal(d.calls.length,0);
});
