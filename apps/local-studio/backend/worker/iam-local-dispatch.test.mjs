import assert from 'node:assert/strict';
import test from 'node:test';
import { runIamLocal } from './iam-local-dispatch.js';

const input = { actorId: 'u', accountId: 'a', connectionId: 'c', instanceId: 'i', command: 'pwd',
  cwd: '', timeoutMs: 1000, approvalId: 'appr_1' };
const target = { id: 'c', lane: 'local', runtime_adapter: 'agentsamd', instance_id: 'i' };
const run = (row, execute) => runIamLocal({}, input, {
  makeRuntime: () => ({ list: async ({accountId}) => accountId === 'a' ? [row] : [] }),
  makeBinding: () => ({ execute }),
});
test('fail before execution on a different machine, lane or adapter', async () => {
  for (const change of [{id:'d'}, {instance_id:'j'}, {lane:'remote'}, {runtime_adapter:'execos_legacy'}]) {
    const out = await run({...target, ...change}, assert.fail);
    assert.equal(out.error, 'local_target_mismatch');
  }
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
