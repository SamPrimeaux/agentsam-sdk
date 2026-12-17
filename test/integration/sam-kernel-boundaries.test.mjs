import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentSamClient } from '../../src/sam/client.js';
import { createSamOS } from '../../src/sam/os.js';

const operation = (id, handler = async input => input) => ({
  id, module: 'test', action: 'probe', summary: 'Portable SAM kernel test',
  execution: { lanes: ['local'], model: 'never', network: 'none', sideEffects: 'none' },
  risk: 'read_only', handler,
});

test('domain convenience API defaults to configured client root, not ambient process root', async () => {
  const root = '/fixture/repository-b';
  const os = createSamOS({ core: false });
  os.install([operation('repository.inspect', async (input, ctx) => ({ input, cwd: ctx.cwd }))]);
  const sam = new AgentSamClient({ os, cwd: root });
  const result = await sam.repository.inspect();
  assert.equal(result.ok, true);
  assert.equal(result.data.input.root, root);
  assert.equal(result.data.input.cwd, root);
  assert.equal(result.data.cwd, root);
  const explicit = await sam.repository.inspect({ root: '/fixture/repository-a' });
  assert.equal(explicit.data.input.root, '/fixture/repository-a');
});

test('SAM isolated OS installs operations atomically', () => {
  const os = createSamOS({ core: false });
  os.install([operation('test.existing')]);
  const before = os.status();
  assert.throws(() => os.install([operation('test.new'), operation('test.existing')]), /duplicate/);
  assert.equal(os.get('test.new'), null);
  assert.deepEqual(os.status(), before);
  assert.throws(() => os.install([operation('test.repeat'), operation('test.repeat')]), /duplicate/);
  assert.equal(os.get('test.repeat'), null);
  assert.throws(() => os.install([operation('test.valid'), { id: 'bad.id' }]), /handler must be a function/);
  assert.equal(os.get('test.valid'), null);
});

test('SamOS is the only handler execution boundary and denies writes before dispatch', async () => {
  let handlerCalls = 0;
  let authorizationCalls = 0;
  const os = createSamOS({ core: false });
  os.install([{
    ...operation('fixture.write', async () => {
      handlerCalls += 1;
      return { changed: true };
    }),
    risk: 'write',
    execution: { lanes: ['local'], model: 'never', network: 'none', sideEffects: 'local_write' },
  }]);

  const denied = new AgentSamClient({
    os,
    authorizeCapability: async () => {
      authorizationCalls += 1;
      return false;
    },
  });
  const result = await denied.invoke('fixture.write', {});

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'sam_operation_not_authorized');
  assert.equal(authorizationCalls, 1);
  assert.equal(handlerCalls, 0);

  const missingAuthority = await new AgentSamClient({ os }).invoke('fixture.write', {});
  assert.equal(missingAuthority.ok, false);
  assert.equal(missingAuthority.error.code, 'sam_authorization_unavailable');
  assert.equal(handlerCalls, 0);
});

test('SamOS validates outputs, enforces actual lane availability and honors pre-cancelled work', async () => {
  let outputCalls = 0;
  let remoteCalls = 0;
  let cancelledCalls = 0;
  const os = createSamOS({ core: false });
  os.install([
    {
      ...operation('fixture.output', async () => {
        outputCalls += 1;
        return { unexpected: true };
      }),
      output_schema: {
        type: 'object',
        required: ['accepted'],
        properties: { accepted: { type: 'boolean' } },
        additionalProperties: false,
      },
    },
    {
      ...operation('fixture.remote', async () => {
        remoteCalls += 1;
        return { ok: true };
      }),
      execution: { lanes: ['remote'], model: 'never', network: 'none', sideEffects: 'none' },
    },
    operation('fixture.cancelled', async () => {
      cancelledCalls += 1;
      return { ok: true };
    }),
  ]);

  const client = new AgentSamClient({ os });
  const invalidOutput = await client.invoke('fixture.output', {});
  assert.equal(invalidOutput.ok, false);
  assert.equal(invalidOutput.error.code, 'output.accepted:required');
  assert.equal(outputCalls, 1);

  const remote = await client.invoke('fixture.remote', {}, { lane: 'remote' });
  assert.equal(remote.ok, false);
  assert.equal(remote.error.code, 'sam_execution_lane_unavailable');
  assert.equal(remoteCalls, 0);

  const controller = new AbortController();
  controller.abort();
  const cancelled = await client.invoke('fixture.cancelled', {}, { signal: controller.signal });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.receipt.status, 'cancelled');
  assert.equal(cancelled.error.code, 'sam_operation_cancelled');
  assert.equal(cancelledCalls, 0);
});

test('AgentSamClient instances keep independent SamOS registries', async () => {
  const first = new AgentSamClient();
  const second = new AgentSamClient();
  first.os.install([operation('fixture.first_only')]);

  assert.ok(first.os.get('fixture.first_only'));
  assert.equal(second.os.get('fixture.first_only'), null);
});

test('AgentSamClient never dispatches a handler when supplied a non-executing OS facade', async () => {
  let handlerCalls = 0;
  const def = operation('fixture.no_executor', async () => {
    handlerCalls += 1;
    return { ok: true };
  });
  const client = new AgentSamClient({
    autoSeed: false,
    os: { get: id => id === def.id ? def : null, list: () => [def] },
  });

  const result = await client.invoke(def.id, {});
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'sam_os_executor_required');
  assert.equal(handlerCalls, 0);
});

test('SamOS validates input before asking the host to authorize it', async () => {
  let authorizationCalls = 0;
  let handlerCalls = 0;
  const os = createSamOS({
    core: false,
    authorize: async () => {
      authorizationCalls += 1;
      return true;
    },
  });
  os.install([{
    ...operation('fixture.input_before_auth', async () => {
      handlerCalls += 1;
      return { accepted: true };
    }),
    input_schema: {
      type: 'object',
      required: ['projectId'],
      properties: { projectId: { type: 'string', minLength: 1 } },
      additionalProperties: false,
    },
  }]);
  const client = new AgentSamClient({ os });

  const invalid = await client.invoke('fixture.input_before_auth', { projectId: '' });
  assert.equal(invalid.ok, false);
  assert.equal(authorizationCalls, 0);
  assert.equal(handlerCalls, 0);

  const valid = await client.invoke('fixture.input_before_auth', { projectId: 'project-a' });
  assert.equal(valid.ok, true);
  assert.equal(authorizationCalls, 1);
  assert.equal(handlerCalls, 1);
});

test('SamOS exposes an explicit receipt persistence hook without pretending it is durable by default', async () => {
  const persisted = [];
  const os = createSamOS({
    core: false,
    persistReceipt: async (receipt, metadata) => {
      persisted.push({ receipt, metadata });
    },
  });
  os.install([operation('fixture.persisted', async () => ({ value: 7 }))]);
  const client = new AgentSamClient({ os });

  const result = await client.invoke('fixture.persisted', {});
  assert.equal(result.ok, true);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].receipt.receipt.id, result.receipt.id);
  assert.equal(persisted[0].metadata.operation.id, 'fixture.persisted');
});


test('a per-invocation authorization callback cannot override the configured host denial', async () => {
  let executed = false;
  const os = createSamOS({ core: false, operations: [{
    ...operation('fixture.protected', async () => { executed = true; return {}; }),
    risk: 'write', execution: { lanes: ['local'], model: 'never', network: 'none', sideEffects: 'local_write' },
  }] });
  const client = new AgentSamClient({ os, authorizeCapability: async () => false });
  const result = await client.invoke('fixture.protected', {}, { authorizeCapability: async () => true });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'sam_operation_not_authorized');
  assert.equal(executed, false);
});

test('registered operations cannot dispatch after cancellation during authorization', async () => {
  const controller = new AbortController();
  let calls = 0;
  const os = createSamOS({ core: false, authorize: async () => {
    controller.abort();
    return true;
  } });
  os.install([operation('fixture.cancel_after_auth', async () => { calls += 1; return {}; })]);
  const sam = new AgentSamClient({ os });
  const result = await sam.invoke('fixture.cancel_after_auth', {}, { signal: controller.signal });
  assert.equal(result.error.code, 'sam_operation_cancelled');
  assert.equal(result.receipt.status, 'cancelled');
  assert.equal(calls, 0);
});

test('registered operation status distinguishes declared lanes from bound execution lanes', async () => {
  let calls = 0;
  const os = createSamOS({ core: false });
  os.install([{
    ...operation('fixture.remote_only', async () => { calls += 1; return {}; }),
    execution: { lanes: ['remote'], model: 'never', network: 'none', sideEffects: 'none' },
  }, operation('fixture.local')]);
  const sam = new AgentSamClient({ os });
  const status = await sam.status('fixture.remote_only');
  assert.equal(status.registered, true);
  assert.equal(status.bound, false);
  assert.equal(status.ready, false);
  assert.equal(status.readiness, 'unavailable');
  assert.deepEqual(status.declared_lanes, ['remote']);
  assert.deepEqual(status.bound_lanes, []);
  const conflict = await sam.invoke('fixture.local', {}, { lane: 'local', execution: { lane: 'remote' } });
  assert.equal(conflict.error.code, 'sam_execution_lane_conflict');
  assert.equal(calls, 0);
});
