import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  refreshConnectionCredential, startCredentialRefresh, readCredentialRefreshState,
  scheduleCredentialRefresh,
} from '../../src/remote-control/credential-refresh.js';
import { deviceEnrollmentPath, ensureFileKey } from '../../src/remote-control/device-enrollment.js';
import { writeMachineConfig, readMachineConfig, connectionConfigPath } from '../../src/remote-control/machine-connection.js';
import { runRemote } from '../../src/commands/remote.js';

const tempHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-refresh-'));
const thumbprintOf = (jwk) => crypto.createHash('sha256')
  .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest('base64url');

/** Pair + enroll (file key) one connection/instance in a temp home. */
function seedConnection(home, { connectionId, instanceId, scopes = ['terminal.read', 'terminal.execute'] }) {
  const cfg = {
    server: 'https://agentsam.example.com', connectionId, instanceId,
    credential: `agsc_legacy_${connectionId}`, endpointUrl: 'http://127.0.0.1:18765',
    remoteAccess: { mode: 'local' },
  };
  writeMachineConfig(cfg, home, {});
  const signer = ensureFileKey({ home, env: {}, instanceId });
  const thumbprint = thumbprintOf(signer.publicKeyJwk);
  const record = {
    schema: 'agentsam.device-enrollment.v1', installationId: `pinst_${instanceId}`,
    keyId: `pdk_${instanceId}`, instanceId, thumbprint,
    storageClass: 'file', scopes, enrolledAt: new Date().toISOString(),
  };
  const file = deviceEnrollmentPath(home, {}, instanceId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  return { cfg, record };
}

function mintFetch(calls, { fail = false } = {}) {
  return async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    if (fail) return { ok: false, status: 401, json: async () => ({ error: 'assertion_invalid' }) };
    const [, claims] = body.client_assertion.split('.');
    const decoded = JSON.parse(Buffer.from(claims, 'base64url').toString());
    return {
      ok: true, status: 201,
      json: async () => ({
        ok: true, credential: `agsc_minted_${body.connection_id}`,
        connectionId: body.connection_id, scopes: body.scope.split(' '),
        expiresAt: Math.floor(Date.now() / 1000) + 900,
        issuedByDeviceKeyId: `pdk_for_${decoded.iss}`,
      }),
    };
  };
}

test('mint stores per-connection, preserves fields, assertion is device-bound', async () => {
  const home = tempHome();
  const { cfg, record } = seedConnection(home, { connectionId: 'conn_a', instanceId: 'tinst_a' });
  const calls = [];
  const result = await refreshConnectionCredential({ cfg, home, env: {}, fetchImpl: mintFetch(calls) });
  assert.equal(result.ok, true);
  assert.equal(result.state, 'refreshed');
  assert.deepEqual(result.scopes, ['terminal.read', 'terminal.execute']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://agentsam.example.com/api/machines/credential');
  const [header, claims, signature] = calls[0].body.client_assertion.split('.');
  assert.equal(JSON.parse(Buffer.from(header, 'base64url').toString()).kid, record.thumbprint);
  const decoded = JSON.parse(Buffer.from(claims, 'base64url').toString());
  assert.equal(decoded.iss, 'pinst_tinst_a');
  assert.equal(decoded.aud, 'https://agentsam.example.com/api/machines/credential');
  assert.equal(Buffer.from(signature, 'base64url').length, 64);
  const saved = readMachineConfig(home, {}, { connectionId: 'conn_a' });
  assert.equal(saved.credential, 'agsc_minted_conn_a');
  assert.deepEqual(saved.remoteAccess, { mode: 'local' });
  assert.equal(saved.credentialThumbprint, record.thumbprint);
  assert.ok(saved.credentialExpiresAt > Math.floor(Date.now() / 1000));
  assert.equal(fs.statSync(connectionConfigPath('conn_a', home, {})).mode & 0o777, 0o600);
  const state = readCredentialRefreshState('conn_a', home, {});
  assert.equal(state.state, 'refreshed');
  assert.equal(JSON.stringify(state).includes('agsc_minted'), false, 'state never carries the secret');
});

test('two connections refresh concurrently without clobbering each other', async () => {
  const home = tempHome();
  const a = seedConnection(home, { connectionId: 'conn_a', instanceId: 'tinst_a' });
  const b = seedConnection(home, { connectionId: 'conn_b', instanceId: 'tinst_b', scopes: ['terminal.read'] });
  assert.notEqual(a.record.thumbprint, b.record.thumbprint);
  const calls = [];
  const lane = await startCredentialRefresh({
    configs: [a.cfg, b.cfg], home, env: {}, fetchImpl: mintFetch(calls),
    setTimeoutImpl: () => ({ unref() {} }), clearTimeoutImpl: () => {},
  });
  assert.deepEqual(lane.results.map((r) => r.state), ['refreshed', 'refreshed']);
  assert.equal(readMachineConfig(home, {}, { connectionId: 'conn_a' }).credential, 'agsc_minted_conn_a');
  assert.equal(readMachineConfig(home, {}, { connectionId: 'conn_b' }).credential, 'agsc_minted_conn_b');
  assert.deepEqual(readMachineConfig(home, {}, { connectionId: 'conn_b' }).credentialScopes, ['terminal.read']);
  assert.equal(readCredentialRefreshState('conn_a', home, {}).installationId, 'pinst_tinst_a');
  assert.equal(readCredentialRefreshState('conn_b', home, {}).installationId, 'pinst_tinst_b');
  lane.stop();
});

test('failure keeps the current credential and records truthful state', async () => {
  const home = tempHome();
  const { cfg } = seedConnection(home, { connectionId: 'conn_a', instanceId: 'tinst_a' });
  const result = await refreshConnectionCredential({ cfg, home, env: {}, fetchImpl: mintFetch([], { fail: true }) });
  assert.equal(result.ok, false);
  assert.equal(result.state, 'failed');
  assert.equal(result.error, 'assertion_invalid');
  assert.equal(readMachineConfig(home, {}, { connectionId: 'conn_a' }).credential, 'agsc_legacy_conn_a');
  assert.equal(readCredentialRefreshState('conn_a', home, {}).lastError, 'assertion_invalid');
});

test('no enrollment: pairing untouched, no network, no state', async () => {
  const home = tempHome();
  const cfg = { server: 'https://agentsam.example.com', connectionId: 'conn_x', instanceId: 'tinst_x', credential: 'agsc_legacy' };
  writeMachineConfig(cfg, home, {});
  let fetched = false;
  const result = await refreshConnectionCredential({
    cfg, home, env: {}, fetchImpl: async () => { fetched = true; throw new Error('must not fetch'); },
  });
  assert.equal(result.state, 'not_enrolled');
  assert.equal(fetched, false);
  assert.equal(readMachineConfig(home, {}, { connectionId: 'conn_x' }).credential, 'agsc_legacy');
  assert.equal(readCredentialRefreshState('conn_x', home, {}), null);
});

test('empty recorded scopes refuse to supersede with authenticate-only credential', async () => {
  const home = tempHome();
  const { cfg } = seedConnection(home, { connectionId: 'conn_a', instanceId: 'tinst_a', scopes: [] });
  const result = await refreshConnectionCredential({ cfg, home, env: {}, fetchImpl: mintFetch([]) });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'device_grant_scopes_unknown');
  assert.equal(readMachineConfig(home, {}, { connectionId: 'conn_a' }).credential, 'agsc_legacy_conn_a');
});

test('scheduler retries with exponential backoff, resets on success', async () => {
  const delays = [];
  let attempt = 0;
  const now = () => 1_000_000;
  const stop = scheduleCredentialRefresh({
    expiresAt: now() + 100, now,
    refresh: async () => {
      attempt += 1;
      if (attempt < 3) throw Object.assign(new Error('boom'), { code: 'boom' });
      return { expiresAt: now() + 900 };
    },
    setTimeoutImpl: (fn, ms) => { delays.push(ms); if (delays.length <= 3) queueMicrotask(fn); return { unref() {} }; },
    clearTimeoutImpl: () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  stop();
  // 80% of 100s, then 30s, then 60s backoff, then 80% of 900s.
  assert.deepEqual(delays.slice(0, 4), [80_000, 30_000, 60_000, 720_000]);
});

test('remote refresh-credential command prints truth, never the secret', async () => {
  const home = tempHome();
  seedConnection(home, { connectionId: 'conn_a', instanceId: 'tinst_a' });
  let out = '';
  const code = await runRemote(['refresh-credential', '--connection', 'conn_a'], {
    home, env: {}, write: (v) => { out += v; }, fetchImpl: mintFetch([]),
    interactive: false,
  });
  assert.equal(code, 0);
  assert.match(out, /Device credential minted/);
  assert.match(out, /scopes: terminal\.read, terminal\.execute/);
  assert.match(out, /thumbprint [A-Za-z0-9_-]{12}…/);
  assert.equal(out.includes('agsc_minted'), false);
  assert.equal(readMachineConfig(home, {}, { connectionId: 'conn_a' }).credential, 'agsc_minted_conn_a');
});
