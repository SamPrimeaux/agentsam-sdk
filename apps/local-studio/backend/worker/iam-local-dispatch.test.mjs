import assert from 'node:assert/strict';
import test from 'node:test';
import { runIamLocal } from './iam-local-dispatch.js';

const input = { actorId: 'u', accountId: 'a', connectionId: 'c', instanceId: 'i', command: 'pwd',
  cwd: '', timeoutMs: 1000, approvalId: 'appr_1' };
const target = { id: 'c', lane: 'local', runtime_adapter: 'agentsamd', instance_id: 'i' };
const run = (row, execute) => runIamLocal({}, input, {
  makeRuntime: () => ({
    select: async ({ accountId, connectionId, lane, operation }) => {
      assert.equal(accountId, 'a');
      assert.equal(operation, 'terminal.execute');
      if (row.id !== connectionId || row.lane !== lane) {
        const error = new Error('runtime connection is not selectable');
        error.code = 'runtime_connection_not_selectable';
        throw error;
      }
      return row;
    },
  }),
  makeBinding: () => ({ execute }),
});
test('fail before execution when the selected connection or lane does not match', async () => {
  const wrongConnection = await run({ ...target, id: 'd' }, assert.fail);
  assert.equal(wrongConnection.error, 'runtime_connection_not_selectable');
  const wrongLane = await run({ ...target, lane: 'remote' }, assert.fail);
  assert.equal(wrongLane.error, 'runtime_connection_not_selectable');
  const wrongInstance = await run({ ...target, instance_id: 'j' }, assert.fail);
  assert.equal(wrongInstance.error, 'local_target_mismatch');
});
test('delegate to native policy and retain pending approval', async () => {
  const pending = { ok:false, pending:true, approval_id:'appr_1' };
  const out = await run(target, req => {
    assert.equal(req.toolKey, 'agentsam_terminal_local');
    assert.equal(req.approvalId, 'appr_1');
    assert.equal(req.connectionId, 'c');
    assert.equal(req.principal.sub, "u");
    assert.equal(req.principal.account_id, 'a');
    return pending;
  });
  assert.deepEqual(out, pending);
});
test('pin receipt and preserve nonzero exit', async () => {
  const result = { connection_id:'c', runtime_adapter:'agentsamd', exit_code:1 };
  const out = await run(target, () => ({ok:true, result, job_id:'j'}));
  assert.equal(out.job_id, 'j');
  assert.equal(out.shell_ok, false);
  const bad = await run(target, () => ({ok:true, result:{...result, connection_id:'other'}}));
  assert.equal(bad.error, 'local_result_mismatch');
});


test('local dispatch accepts any registered adapter that supports terminal.execute', async () => {
  const alternate = { ...target, runtime_adapter: 'execos_legacy' };
  const result = { connection_id: 'c', runtime_adapter: 'execos_legacy', exit_code: 0 };
  const out = await run(alternate, () => ({ ok: true, result, job_id: 'j2' }));
  assert.equal(out.job_id, 'j2');
  assert.equal(out.connection_id, 'c');
});
