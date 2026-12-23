import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runContainer, parseContainerArgs } from '../../src/commands/container.js';

function rig() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-ct-'));
  fs.mkdirSync(path.join(home, '.agentsam'));
  fs.writeFileSync(path.join(home, '.agentsam', 'agentsamd.token'), 'a'.repeat(64));
  const calls = []; let out = '';
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body, token: init.headers?.['x-agentsamd-token'] });
    if (url.endsWith('/v1/capabilities')) return { ok: true, status: 200, json: async () => ({ capabilities: { 'container.providers': { apple_container: { provider: 'apple_container', ready: false, state: 'service_stopped', detail: 'stopped', remediation: 'start it', canPrepare: true }, docker: { provider: 'docker', ready: true, state: 'ready' } } } }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { containers: [{ id: 'web', provider: 'apple_container', state: 'running', image: 'nginx' }] } }) };
  };
  return { calls, fetchImpl, home, env: {}, write: (s) => { out += s; }, out: () => out };
}

test('parses create flags into the canonical spec', () => {
  const f = parseContainerArgs(['web', '--image', 'nginx', '--memory', '2g', '--port', '8080:80', '--mount', '/a:/b:ro', '--env', 'K=v=1', '--', 'sleep', '9']);
  assert.equal(f.memoryBytes, 2 * 1024 ** 3);
  assert.deepEqual(f.ports, [{ hostPort: '8080', containerPort: '80' }]);
  assert.deepEqual(f.mounts, [{ source: '/a', target: '/b', readOnly: true }]);
  assert.equal(f.env.K, 'v=1');
  assert.deepEqual(f.command, ['sleep', '9']);
});

test('providers reports readiness with a setup hint for a stopped Apple Container', async () => {
  const r = rig();
  await runContainer(['providers'], r);
  assert.match(r.out(), /apple_container\s+✗ service_stopped/);
  assert.match(r.out(), /container setup --provider apple/);
});

test('setup, create and list use canonical container.* operations with the daemon token', async () => {
  const r = rig();
  await runContainer(['setup', '--provider', 'apple'], r);
  await runContainer(['create', 'web', '--image', 'nginx', '--provider', 'apple'], r);
  await runContainer(['list'], r);
  const ops = r.calls.map((c) => c.body?.operation);
  assert.deepEqual(ops, ['container.start', 'container.create', 'container.list']);
  assert.deepEqual(r.calls[0].body.input, { scope: 'provider', provider: 'apple_container' });
  assert.equal(r.calls[1].body.input.readOnly, undefined);
  assert.equal(r.calls[0].token, 'a'.repeat(64));
});

test('delete requires --yes', async () => {
  const r = rig();
  await assert.rejects(runContainer(['delete', 'web'], r), /delete_confirmation_required/);
  await runContainer(['delete', 'web', '--yes'], r);
  assert.equal(r.calls.at(-1).body.operation, 'container.delete');
});

test('logs uses container.logs with a bounded tail', async () => {
  const r = rig();
  await runContainer(['logs', 'web', '--provider', 'apple', '--tail', '50'], r);
  assert.equal(r.calls.at(-1).body.operation, 'container.logs');
  assert.deepEqual(r.calls.at(-1).body.input, { id: 'web', provider: 'apple_container', tail: 50 });
});
