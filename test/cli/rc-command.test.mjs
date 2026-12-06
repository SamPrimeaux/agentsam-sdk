import assert from 'node:assert/strict';
import test from 'node:test';
import { runRc } from '../../src/commands/rc.js';

function harness(response = {}) {
  const calls = [];
  const output = [];
  return {
    calls,
    output,
    options: {
      env: { AGENTSAM_API_KEY: 'aak_test' },
      home: '/tmp/agentsam-rc-test-home',
      write: (value) => output.push(String(value)),
      studioRequestImpl: async (path, options) => {
        calls.push({ path, ...options });
        return typeof response === 'function' ? response(path, options) : response;
      },
    },
  };
}

test('RC machine creation uses the existing account-owned machines API and prints the runtime pairing command', async () => {
  const h = harness({ ok: true, instanceId: 'tinst_123', connectionId: 'conn_123', code: 'agsm-once', expiresAt: 1_800_000_000 });
  const result = await runRc(['machines', 'create', '--name', 'Build VM', '--lane', 'remote', '--substrate', 'vm', '--host', 'https://studio.example.test'], h.options);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].path, '/api/machines');
  assert.equal(h.calls[0].method, 'POST');
  assert.equal(h.calls[0].authorityMode, 'account');
  assert.equal(h.calls[0].hostOrigin, 'https://studio.example.test');
  assert.deepEqual(h.calls[0].body, { name: 'Build VM', executionLane: 'remote', substrate: 'vm' });
  assert.equal(result.code, 'agsm-once');
  assert.match(h.output.join(''), /agentsam runtime connect --server https:\/\/studio\.example\.test --code agsm-once/);
});

test('RC list and update use the same machine records without a second local registry', async () => {
  const h = harness((path) => path === '/api/machines'
    ? { ok: true, machines: [{ name: 'Mac', instanceId: 'tinst_1', connectionId: 'conn_1', executionLane: 'local', substrate: 'host', isActive: true, isDefault: true }] }
    : { ok: true, machine: { connectionId: 'conn_1', name: 'Studio Mac' } });
  const listed = await runRc(['machines', 'list', '--host', 'https://studio.example.test'], h.options);
  assert.equal(listed.machines[0].connectionId, 'conn_1');
  assert.match(h.output.join(''), /AgentSam Remote Control/);

  const updated = await runRc(['machines', 'update', '--connection', 'conn_1', '--name', 'Studio Mac', '--inactive', '--priority', '20'], h.options);
  assert.equal(updated.ok, true);
  assert.equal(h.calls[1].path, '/api/machines/conn_1');
  assert.equal(h.calls[1].method, 'PATCH');
  assert.deepEqual(h.calls[1].body, { name: 'Studio Mac', isActive: false, priority: 20 });
});

test('RC rotate, revoke, remove and tunnel operations target the existing connection resource', async () => {
  const h = harness({ ok: true, code: 'agsm-rotate', instanceId: 'tinst_1', connectionId: 'conn_1', expiresAt: 1_800_000_000 });
  await runRc(['machines', 'rotate', '--connection', 'conn_1'], h.options);
  await runRc(['machines', 'revoke', '--connection', 'conn_1'], h.options);
  await runRc(['machines', 'remove', '--connection', 'conn_1'], h.options);
  await runRc(['machines', 'tunnel', '--connection', 'conn_1', '--provider', 'cloudflare', '--url', 'https://tunnel.example.test'], h.options);
  assert.deepEqual(h.calls.map((call) => [call.path, call.method]), [
    ['/api/machines/conn_1/rotate', 'POST'],
    ['/api/machines/conn_1/revoke', 'POST'],
    ['/api/machines/conn_1', 'DELETE'],
    ['/api/machines/conn_1/tunnel', 'PUT'],
  ]);
  assert.deepEqual(h.calls[3].body, { provider: 'cloudflare', publicUrl: 'https://tunnel.example.test' });
});

test('resource-scoped service credentials use the existing AGENTSAM_BRIDGE_KEY slot', async () => {
  const h = harness({ ok: true, machines: [] });
  h.options.env = { AGENTSAM_BRIDGE_KEY: 'brk_machine_scope' };
  await runRc(['machines', 'list', '--service'], h.options);
  assert.equal(h.calls[0].authorityMode, 'bridge');
  assert.equal(h.calls[0].hostOrigin, 'https://agentsam.inneranimalmedia.com');
});

test('RC rejects malformed machine identifiers and incomplete tunnel setup', async () => {
  const h = harness({});
  await assert.rejects(runRc(['machines', 'rotate', '--connection', 'not-a-connection'], h.options), /requires --connection/);
  await assert.rejects(runRc(['machines', 'tunnel', '--connection', 'conn_1', '--url', 'https://tunnel.example.test'], h.options), /requires --provider/);
});


test('RC creates a named sandbox runtime on an existing machine without changing its identity', async () => {
  const h = harness({ ok: true, instanceId: 'tinst_existing', connectionId: 'conn_123', code: 'agsm-once' });
  await runRc(['machines','create','--instance-id','tinst_existing','--runtime-name','build','--lane','sandbox','--substrate','container'], h.options);
  assert.deepEqual(h.calls[0].body, { name: '', executionLane: 'sandbox', substrate: 'container', instanceId: 'tinst_existing', runtimeName: 'build' });
  await assert.rejects(runRc(['machines','create','--lane','sandbox','--substrate','host'], h.options), /isolated|container/);
  assert.equal(h.calls.length, 1);
});
