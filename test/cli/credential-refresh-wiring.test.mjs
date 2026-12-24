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
import { deviceEnrollmentPath, ensureFileKey, readDeviceEnrollment } from '../../src/remote-control/device-enrollment.js';
import { writeMachineConfig, readMachineConfig, connectionConfigPath, listMachineConfigs } from '../../src/remote-control/machine-connection.js';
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
    // Mint-by-instance: the server resolves the connection for the instance.
    const connectionId = body.connection_id || `conn_for_${body.instance_id}`;
    return {
      ok: true, status: 201,
      json: async () => ({
        ok: true, credential: `agsc_minted_${connectionId}`,
        connectionId, instanceId: body.instance_id || null, scopes: body.scope.split(' '),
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

/** Enroll an instance with NO pairing config and a legacy record naming
 * neither server nor connectionId — Sam's live iMac state. */
function seedEnrollmentOnly(home, { instanceId, scopes = ['terminal.read', 'terminal.execute'] }) {
  const signer = ensureFileKey({ home, env: {}, instanceId });
  const record = {
    schema: 'agentsam.device-enrollment.v1', installationId: `pinst_${instanceId}`,
    keyId: `pdk_${instanceId}`, instanceId, thumbprint: thumbprintOf(signer.publicKeyJwk),
    storageClass: 'file', scopes, enrolledAt: new Date().toISOString(),
  };
  const file = deviceEnrollmentPath(home, {}, instanceId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  return record;
}

test('refresh --instance-id: enrolled instance with no pairing config mints by instance and materializes it, default untouched', async () => {
  const home = tempHome();
  // Default pairing is the tunnel; the iMac is enrolled but has no config.
  seedConnection(home, { connectionId: 'conn_tunnel', instanceId: 'tinst_tunnel' });
  seedEnrollmentOnly(home, { instanceId: 'tinst_imac' });
  assert.equal(readMachineConfig(home, {}, { instanceId: 'tinst_imac' }), null);
  assert.equal(readMachineConfig(home, {}).connectionId, 'conn_tunnel');

  // Status before refresh: both truths visible, credential_refresh non-null.
  let statusOut = '';
  const statusCode = await runRemote(['status', '--json'], {
    home, env: {}, interactive: false, write: (v) => { statusOut += v; },
    probeAgentsamdImpl: async () => ({ ok: true, url: 'http://127.0.0.1:18765/health' }),
    studioRequestImpl: async () => ({ machines: [] }),
  });
  assert.equal(statusCode, 0);
  const before = JSON.parse(statusOut);
  assert.deepEqual(before.pairings.map((p) => [p.connection_id, p.instance_id, p.is_default]),
    [['conn_tunnel', 'tinst_tunnel', true]]);
  assert.ok(before.credential_refresh, 'credential_refresh must not be null while an enrollment exists');
  const imacBefore = before.credential_refreshes.find((s) => s.instanceId === 'tinst_imac');
  assert.equal(imacBefore.state, 'enrolled_not_refreshed');
  assert.equal(imacBefore.connectionId, null);

  const calls = [];
  let out = '';
  const code = await runRemote(['refresh-credential', '--instance-id', 'tinst_imac'], {
    home, env: {}, interactive: false, write: (v) => { out += v; },
    fetchImpl: mintFetch(calls),
  });
  assert.equal(code, 0, out);
  assert.match(out, /created the local pairing for this instance/);
  assert.equal(out.includes('agsc_minted'), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.instance_id, 'tinst_imac');
  assert.equal('connection_id' in calls[0].body, false, 'mint by instance, not by a guessed connection');
  assert.equal(calls[0].url, 'https://agentsam.example.com/api/machines/credential',
    'server borrowed from the existing local pairing');

  const imac = readMachineConfig(home, {}, { instanceId: 'tinst_imac' });
  assert.equal(imac.connectionId, 'conn_for_tinst_imac');
  assert.equal(imac.server, 'https://agentsam.example.com');
  assert.equal(imac.credential, 'agsc_minted_conn_for_tinst_imac');
  // Tunnel default and its credential are untouched.
  assert.equal(readMachineConfig(home, {}).connectionId, 'conn_tunnel');
  assert.equal(readMachineConfig(home, {}, { connectionId: 'conn_tunnel' }).credential, 'agsc_legacy_conn_tunnel');
  assert.deepEqual(listMachineConfigs(home, {}).map((c) => c.connectionId).sort(),
    ['conn_for_tinst_imac', 'conn_tunnel']);
  // Enrollment record backfilled with server + connectionId.
  const record = readDeviceEnrollment(home, {}, 'tinst_imac');
  assert.equal(record.server, 'https://agentsam.example.com');
  assert.equal(record.connectionId, 'conn_for_tinst_imac');
  assert.equal(readCredentialRefreshState('conn_for_tinst_imac', home, {}).state, 'refreshed');

  // Status after: both pairings listed, tunnel still default, iMac refreshed.
  statusOut = '';
  await runRemote(['status', '--json'], {
    home, env: {}, interactive: false, write: (v) => { statusOut += v; },
    probeAgentsamdImpl: async () => ({ ok: true, url: 'http://127.0.0.1:18765/health' }),
    studioRequestImpl: async () => ({ machines: [] }),
  });
  const after = JSON.parse(statusOut);
  assert.deepEqual(after.pairings.map((p) => [p.connection_id, p.instance_id, p.is_default]).sort(),
    [['conn_for_tinst_imac', 'tinst_imac', false], ['conn_tunnel', 'tinst_tunnel', true]]);
  assert.equal(after.credential_refreshes.find((s) => s.instanceId === 'tinst_imac').state, 'refreshed');
  assert.equal(JSON.stringify(after).includes('agsc_'), false, 'status never carries credentials');

  // Whoami carries the same pairings/enrollment truth.
  let whoOut = '';
  const whoCode = await runRemote(['whoami', '--json'], {
    home, env: {}, interactive: false, write: (v) => { whoOut += v; },
    authorityLoader: async () => null,
  });
  assert.equal(whoCode, 0);
  const who = JSON.parse(whoOut);
  assert.equal(who.pairings.length, 2);
  assert.ok(who.credential_refresh);
  assert.equal(who.enrollments.some((e) => e.instance_id === 'tinst_imac'), true);
});

test('refresh --instance-id unknown: error names the searched instance and known instances, no network', async () => {
  const home = tempHome();
  seedConnection(home, { connectionId: 'conn_tunnel', instanceId: 'tinst_tunnel' });
  seedEnrollmentOnly(home, { instanceId: 'tinst_imac' });
  let fetched = false;
  let out = '';
  const code = await runRemote(['refresh-credential', '--instance-id', 'tinst_nope'], {
    home, env: {}, interactive: false, write: (v) => { out += v; },
    fetchImpl: async () => { fetched = true; throw new Error('must not fetch'); },
  });
  assert.equal(code, 2);
  assert.equal(fetched, false);
  assert.match(out, /tinst_nope/);
  assert.match(out, /tinst_tunnel/);
  assert.match(out, /tinst_imac/);
  assert.doesNotMatch(out, /not paired\. Run remote setup/);
});
