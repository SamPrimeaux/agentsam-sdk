import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { renderRemoteWordmark, renderRemoteIdentity, createDedupedWriter } from '../../src/remote-control/presentation.js';
import { ensureRemoteSession, readRemoteSession, createRemoteShutdown, isRemoteSessionId } from '../../src/remote-control/session.js';
import { runRemote } from '../../src/commands/remote.js';

const tempHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-rc-presentation-'));

test('wordmark is compact, centered, and color-free when asked', () => {
  const plain = renderRemoteWordmark({ columns: 80, color: false, version: 'v0.1.3' });
  assert.match(plain, /🦍💎 AgentSam Remote Control/);
  assert.equal(plain.includes('\u001b['), false);
  const narrow = renderRemoteWordmark({ columns: 32, color: false });
  assert.ok(narrow.split('\n').every((row) => [...row].length <= 40));
  const companion = renderRemoteWordmark({ columns: 80, color: false, companionEmoji: '🦝' });
  assert.match(companion, /🦝💎 AgentSam/);
});

test('identity blocks claim Online only when verified', () => {
  const base = {
    account: 'info@inneranimals.com', authority: 'AgentSam API Key',
    credential: 'Sams-iMac.local', deviceName: 'Sams-iMac.local',
    deviceId: 'tinst_abc', sessionId: '123e4567-e89b-42d3-a456-426614174000', color: false,
  };
  const verified = renderRemoteIdentity({ ...base, verified: true, status: 'Online' });
  assert.match(verified, /✔ Remote execution verified/);
  assert.match(verified, /◆ Online/);
  assert.match(verified, /Return to ChatGPT or Claude/);
  assert.match(verified, /remote --logout/);
  const unknown = renderRemoteIdentity({ ...base, verified: false, status: 'Unknown' });
  assert.match(unknown, /not verified/);
  assert.equal(unknown.includes('◆ Online'), false);
});

test('duplicate status lines are suppressed', () => {
  const out = [];
  const write = createDedupedWriter((value) => out.push(value));
  write('  ✓ Device marked as offline. Disconnected.\n');
  write('  ✓ Device marked as offline. Disconnected.\n');
  assert.equal(out.length, 1);
});

test('session UUID is minted once and restored across runs', () => {
  const home = tempHome();
  const first = ensureRemoteSession({ home, env: {}, hostOrigin: 'https://studio.example.test', connectionId: 'conn_1' });
  assert.equal(isRemoteSessionId(first.sessionId), true);
  assert.equal(first.restored, false);
  const second = ensureRemoteSession({ home, env: {}, hostOrigin: 'https://studio.example.test', connectionId: 'conn_1' });
  assert.equal(second.sessionId, first.sessionId);
  assert.equal(second.restored, true);
  assert.equal(readRemoteSession(home, {}).sessionId, first.sessionId);
});

test('shutdown marks offline exactly once even on a second SIGINT', async () => {
  const calls = [];
  const out = [];
  const shutdown = createRemoteShutdown({
    cfg: { server: 'https://studio.example.test', credential: 'secret', connectionId: 'conn_1' },
    session: { sessionId: '123e4567-e89b-42d3-a456-426614174000' },
    fetchImpl: async (url, init) => {
      calls.push(JSON.parse(init.body));
      return { status: 200, json: async () => ({ session: { id: '123e4567-e89b-42d3-a456-426614174000', state: 'offline' } }) };
    },
    write: (value) => out.push(value),
    stopHeartbeat: () => calls.push('heartbeat-stopped'),
  });
  const [a, b] = await Promise.all([shutdown('sigint'), shutdown('sigint')]);
  assert.equal(a.markedOffline, true);
  assert.equal(b.markedOffline, true);
  assert.equal(calls.filter((call) => call?.session?.state === 'offline').length, 1);
  assert.equal(out.join('').match(/marked as offline/g).length, 1);
});

test('whoami --json reports identity with unknown (unprobed) status', async () => {
  const home = tempHome();
  const out = [];
  const code = await runRemote(['whoami', '--json', '--no-color'], {
    home, env: {}, interactive: false, write: (value) => out.push(value),
    readMachineConfigImpl: () => ({ server: 'https://studio.example.test', connectionId: 'conn_1', instanceId: 'tinst_abc', credential: 'secret' }),
    authorityLoader: async () => ({ value: 'key', kind: 'agentsam_api_key', account: { email: 'info@inneranimals.com' } }),
    hostname: 'Sams-iMac.local',
  });
  assert.equal(code, 0);
  const identity = JSON.parse(out.join(''));
  assert.equal(identity.account, 'info@inneranimals.com');
  assert.equal(identity.authority, 'AgentSam API Key');
  assert.equal(identity.device_id, 'tinst_abc');
  assert.equal(isRemoteSessionId(identity.session_id), true);
  assert.equal(identity.status, 'unknown');
  assert.equal(identity.verified, false);
  assert.equal(JSON.stringify(identity).includes('secret'), false);
});

test('status never calls stored pairing connected', async () => {
  const out = [];
  await runRemote(['status', '--json'], {
    home: tempHome(), env: {}, interactive: false, write: (value) => out.push(value),
    readMachineConfigImpl: () => ({ server: 'https://studio.example.test', connectionId: 'conn_1', instanceId: 'tinst_abc', credential: 'secret' }),
    probeAgentsamdImpl: async () => ({ ok: true, url: 'http://127.0.0.1:18765' }),
    studioRequestImpl: async () => ({ machines: [{ connectionId: 'conn_1', instanceId: 'tinst_abc', isActive: true, endpointUrl: 'https://x.example.com', health: 'healthy', healthCheckedAt: 1 }] }),
  });
  const status = JSON.parse(out.join(''));
  assert.equal(status.pairing.paired, true);
  assert.equal(status.pairing.connected, false);
  assert.equal(status.pairing.state, 'unknown');
});

test('identity Session is the auth_sessions id; RC session is labeled separately', () => {
  const out = renderRemoteIdentity({
    account: 'info@inneranimals.com', authority: 'AgentSam session',
    credential: 'Sams-iMac.local', deviceName: 'Sams-iMac.local', deviceId: 'tinst_abc',
    authSessionId: 'auth_sess_123', rcSessionId: '123e4567-e89b-42d3-a456-426614174000',
    verified: false, status: 'Unknown', color: false,
  });
  assert.match(out, /Session\s+auth_sess_123/);
  assert.match(out, /RC session\s+123e4567/);
  const apiKeyOnly = renderRemoteIdentity({
    account: 'info@inneranimals.com', authority: 'AgentSam API Key',
    credential: 'Sams-iMac.local', deviceName: 'Sams-iMac.local', deviceId: 'tinst_abc',
    rcSessionId: '123e4567-e89b-42d3-a456-426614174000',
    verified: false, status: 'Unknown', color: false,
  });
  assert.match(apiKeyOnly, /Session\s+123e4567/);
  assert.equal(apiKeyOnly.includes('RC session'), false);
});

test('whoami --json reports auth_session_id distinct from RC session_id', async () => {
  const home = tempHome();
  const out = [];
  const code = await runRemote(['whoami', '--json', '--no-color'], {
    home, env: {}, interactive: false, write: (value) => out.push(value),
    readMachineConfigImpl: () => ({ server: 'https://studio.example.test', connectionId: 'conn_1', instanceId: 'tinst_abc', credential: 'secret' }),
    authorityLoader: async () => ({ value: 'sess', kind: 'agentsam_local_studio_session', session: { session_id: 'auth_sess_123', email: 'info@inneranimals.com' } }),
    hostname: 'Sams-iMac.local',
  });
  assert.equal(code, 0);
  const identity = JSON.parse(out.join(''));
  assert.equal(identity.auth_session_id, 'auth_sess_123');
  assert.equal(identity.authority, 'AgentSam session');
  assert.equal(isRemoteSessionId(identity.rc_session_id), true);
  assert.equal(identity.session_id, identity.rc_session_id);
});
