import test from 'node:test';
import assert from 'node:assert/strict';
import { createSamOS } from '../../src/sam/os.js';
import { RUNTIME_OPERATION_IDS, runtimeOperationEffect } from '../../packages/runtime-protocol/src/operations.js';

const runtimeStub = (calls) => ({
  async invoke(request) { calls.push(request); return { ok: true, result: { echoed: request.operation }, execution_lane: request.lane || 'local' }; },
});

test('every canonical runtime operation is classified and unknown ones fail closed', () => {
  for (const id of RUNTIME_OPERATION_IDS) assert.ok(['read', 'write'].includes(runtimeOperationEffect(id)), id);
  assert.equal(runtimeOperationEffect('filesystem.read'), 'read');
  assert.equal(runtimeOperationEffect('git.log'), 'read');
  assert.equal(runtimeOperationEffect('git.execute'), 'write');
  assert.equal(runtimeOperationEffect('filesystem.write'), 'write');
  assert.equal(runtimeOperationEffect('something.new'), 'write');
});

test('sam.execute reaches runtime operations; reads need no approval, writes need a trusted host', async () => {
  const calls = [];
  const os = createSamOS({ runtime: runtimeStub(calls) });
  const read = await os.execute('git.status', { cwd: '/repo' }, { lane: 'local' });
  assert.equal(read.ok, true);
  assert.deepEqual(read.data, { echoed: 'git.status' });
  assert.equal(calls[0].input.cwd, '/repo');
  assert.equal(calls[0].lane, 'local');

  const denied = await os.execute('filesystem.write', { path: '/x', content: 'y' }, { lane: 'local' });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'sam_host_approval_required');
  assert.equal(calls.length, 1);

  const approving = createSamOS({ runtime: runtimeStub(calls), authorize: () => ({ allow: true }) });
  const written = await approving.execute('filesystem.write', { path: '/x', content: 'y' }, { lane: 'remote', execution: { connection_id: 'c1' } });
  assert.equal(written.ok, true);
  assert.equal(calls[1].connectionId, 'c1');

  const refused = createSamOS({ runtime: runtimeStub(calls), authorize: () => ({ allow: false, code: 'nope', message: 'no' }) });
  assert.equal((await refused.execute('container.delete', {}, {})).ok, false);
  assert.equal(calls.length, 2);
});

test('runtime failures keep their code and an unbound kernel does not pretend to execute', async () => {
  const failing = createSamOS({ runtime: { invoke: async () => { const e = new Error('no connection'); e.code = 'runtime_connection_missing'; throw e; } } });
  const result = await failing.execute('process.list', {}, { lane: 'local' });
  assert.equal(result.error.code, 'runtime_connection_missing');
  const unbound = createSamOS({});
  assert.equal((await unbound.execute('process.list', {}, {})).error.code, 'sam_operation_not_found');
  const bound = createSamOS({ runtime: runtimeStub([]) }).catalog().filter((row) => row.binding_kind === 'runtime').length;
  assert.equal(bound, RUNTIME_OPERATION_IDS.length);
});
