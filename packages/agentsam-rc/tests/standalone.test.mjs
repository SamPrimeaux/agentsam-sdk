import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runRemote } from '../dist/src/commands/remote.js';
import { resolveLocalStudioHostOrigin } from '../dist/src/lib/app-authority.js';
import { studioRequest } from '../dist/src/lib/studio-client.js';
import { readDeviceIdentity } from '../dist/src/lib/device-identity.js';
import { saveAccountSession, readAccountSession } from '../dist/src/lib/account-session.js';
const pkg = new URL('../', import.meta.url);
const canonical = new URL('../../', pkg);
test('RC packages the canonical source, not an SDK npm dependency', () => {
  const manifest = JSON.parse(readFileSync(new URL('package.json', pkg)));
  assert.equal(manifest.version, '0.1.0');
  assert.equal(manifest.dependencies['@inneranimalmedia/agentsam-sdk'], undefined);
  for (const rel of ['src/lib/auth.js', 'src/commands/remote.js', 'src/lib/account-session.js', 'src/lib/studio-client.js', 'apps/agentsam-go-worker/runtime/go.mod']) assert.deepEqual(readFileSync(new URL('dist/' + rel, pkg)), readFileSync(new URL(rel, canonical)));
  assert.equal(execFileSync(process.execPath, ['bin/agentsam-rc', '--version'], { cwd: pkg, encoding: 'utf8' }).trim(), manifest.version);
});
test('standalone RC requires an explicit installation when none is configured', () => {
  assert.equal(resolveLocalStudioHostOrigin(), '');
});
test('native sessions cannot be transmitted to another installation', async () => {
  let called = false;
  await assert.rejects(studioRequest('/api/sdk/context', { hostOrigin: 'https://other.example.test', authorityLoader: async () => ({ value: 'native-session', kind: 'agentsam_local_studio_session', session: { host_origin: 'https://owner.example.test' } }), fetchImpl: async () => { called = true; } }), /different installation/);
  assert.equal(called, false);
});
test('RC explicitly selects its installation and reuses the canonical account authority', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agentsam-rc-test-'));
  try {
    const host = 'https://studio.example.test';
    let auth = false;
    let setup;
    const code = await runRemote(['start','--server',host,'--yes','--local-only'], { home, env: {}, interactive: true, write: () => {}, authorityLoader: async () => auth ? { value: 'native-session', kind: 'agentsam_local_studio_session', session: { host_origin: host } } : { value: '' }, authenticateViaLocalStudioImpl: async ({ studioHost }) => { assert.equal(studioHost, host); auth = true; }, runSetupRuntimeImpl: async (args) => { setup = args; return 0; }, runConnectImpl: async () => 0 });
    assert.equal(code, 0);
    assert.ok(setup.includes(host));
  } finally { rmSync(home, { recursive: true, force: true }); }
});
test('RC logout revokes only its current connection before local cleanup', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agentsam-rc-test-'));
  try {
    const host = 'https://studio.example.test';
    const calls = [];
    const code = await runRemote(['--logout'], { home, env: {}, interactive: false, write: () => {}, readMachineConfigImpl: () => ({ server: host, connectionId: 'conn_123', instanceId: 'tinst_123' }), authorityLoader: async () => ({ value: 'native-session', session: { host_origin: host } }), studioRequestImpl: async (path, opts) => { calls.push([path, opts.hostOrigin, opts.method]); return {}; }, runRuntimeImpl: async () => 0, removeMachineConfigImpl: () => calls.push('remove') });
    assert.equal(code, 0);
    assert.deepEqual(calls, [['/api/machines/conn_123/revoke', host, 'POST'], 'remove']);
    assert.equal(readDeviceIdentity(home, {}).hostOrigin, host);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
test('local account session stores the host and native credential separately', () => {
  const home = mkdtempSync(join(tmpdir(), 'agentsam-rc-test-'));
  try {
    saveAccountSession({ session_id: 'native-session', host_origin: 'https://studio.example.test' }, { home, env: {} });
    const session = readAccountSession({ home, env: {} });
    assert.equal(session.access_token, null);
    assert.equal(session.session_id, 'native-session');
    assert.equal(session.credential_kind, 'agentsam_local_studio_session');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

import { renderRemoteBoot, remoteBootColor } from '../dist/src/lib/remote-boot.js';
test('ANSI boot wordmark fits the terminal and honors NO_COLOR', () => {
  const colored = renderRemoteBoot({ columns: 80, color: true });
  const plain = renderRemoteBoot({ columns: 80, color: false });
  assert.match(colored, /\x1b\[38;2;/);
  assert.match(colored, /\x1b\[38;2;0;45;252m/);
  assert.match(plain, /AGENTSAM REMOTE/);
  assert.doesNotMatch(plain, /\x1b/);
  for (const columns of [78,98,134,178]) {
    const result = renderRemoteBoot({ columns });
    assert.ok(result.replace(/\x1b\[[0-9;]*m/g, '').split('\n').every(row => [...row].length <= columns));
  }
  assert.ok(plain.split('\n').every(row => [...row].length <= 80));
  assert.equal(remoteBootColor({ NO_COLOR: '' }), false);
  assert.equal(remoteBootColor({ TERM: 'dumb' }), false);
  assert.match(renderRemoteBoot({ columns: 30 }), /AGENTSAM REMOTE/);
});
