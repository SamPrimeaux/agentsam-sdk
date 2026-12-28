import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pairThisMachine, machineConfigPath, runtimeTokenPath, removeMachineConfig, readMachineConfig, reportMachine, verifyMachineCredential } from '../../src/remote-control/machine-connection.js';

test('machine pairing stores the server-issued daemon token locally and never sends a local token to the server', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-pair-'));
  const env = { ...process.env, AGENTSAM_HOME: path.join(home, '.agentsam') };
  const runtimeToken = 'a'.repeat(64);
  let requestBody;
  try {
    const result = await pairThisMachine({
      server: 'https://agentsam.example.test',
      code: 'agsm-ABCD-EFGH-JKLM',
      home, env,
      fetch: async (_url, init) => {
        requestBody = JSON.parse(init.body);
        return new Response(JSON.stringify({
          connectionId: 'conn_test', instanceId: 'tinst_test', credential: 'agsc_test', runtimeToken,
          endpointUrl: null,
        }), { status: 201, headers: { 'content-type': 'application/json' } });
      },
    });
    assert.equal(requestBody.runtimeToken, undefined);
    assert.equal(fs.readFileSync(runtimeTokenPath(home, env), 'utf8').trim(), runtimeToken);
    assert.equal(fs.readFileSync(machineConfigPath(home, env), 'utf8').includes(runtimeToken), false);
    assert.equal(fs.statSync(runtimeTokenPath(home, env)).mode & 0o777, 0o600);
    assert.equal(result.cfg.connectionId, 'conn_test');
    assert.equal(result.tokenFile, runtimeTokenPath(home, env));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('machine pairing refuses a missing or malformed daemon token from the server', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-pair-invalid-'));
  const env = { ...process.env, AGENTSAM_HOME: path.join(home, '.agentsam') };
  try {
    await assert.rejects(pairThisMachine({
      server: 'https://agentsam.example.test', code: 'agsm-ABCD-EFGH-JKLM', home, env,
      fetch: async () => new Response(JSON.stringify({
        connectionId: 'conn_test', instanceId: 'tinst_test', credential: 'agsc_test', runtimeToken: 'not-a-token',
      }), { status: 201, headers: { 'content-type': 'application/json' } }),
    }), /valid agentsamd runtime token/);
    assert.equal(fs.existsSync(machineConfigPath(home, env)), false);
    assert.equal(fs.existsSync(runtimeTokenPath(home, env)), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});


test('AGENTSAM_HOME keeps the CLI machine config and runtime token in the daemon state directory', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-home-'));
  const stateDir = path.join(home, 'custom-state');
  const runtimeToken = 'b'.repeat(64);
  const env = { ...process.env, AGENTSAM_HOME: stateDir };
  try {
    const result = await pairThisMachine({
      server: 'https://agentsam.example.test', code: 'agsm-ABCD-EFGH-JKLM', home, env,
      fetch: async () => new Response(JSON.stringify({
        connectionId: 'conn_custom', instanceId: 'tinst_custom', credential: 'agsc_custom', runtimeToken,
      }), { status: 201, headers: { 'content-type': 'application/json' } }),
    });
    assert.equal(result.file, path.join(stateDir, 'machine.json'));
    assert.equal(result.tokenFile, path.join(stateDir, 'agentsamd.token'));
    assert.equal(fs.readFileSync(result.tokenFile, 'utf8').trim(), runtimeToken);
    assert.equal(removeMachineConfig(home, env), true);
    assert.equal(fs.existsSync(result.file), false);
    assert.equal(fs.existsSync(result.tokenFile), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('verification subprocess cannot inherit or overwrite an existing runtime token directory', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-verification-isolation-'));
  const liveState = path.join(home, 'existing-runtime');
  fs.mkdirSync(liveState);
  const tokenFile = path.join(liveState, 'agentsamd.token');
  const original = 'f'.repeat(64);
  fs.writeFileSync(tokenFile, original);
  try {
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('../../scripts/with-ephemeral-tmpdir.mjs', import.meta.url)),
      '--', process.execPath, '-e',
      "require('node:fs').writeFileSync(require('node:path').join(process.env.AGENTSAM_HOME, 'agentsamd.token'), 'test-only')",
    ], { encoding: 'utf8', env: { ...process.env, AGENTSAM_HOME: liveState } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), original);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the shared machine.json record is the contract with the Go daemon (same fixture the daemon test reads)', async () => {
  const fixture = JSON.parse((await import('node:fs')).readFileSync(new URL('../fixtures/machine-config.v1.json', import.meta.url), 'utf8'));
  const { default: os } = await import('node:os');
  const { default: path } = await import('node:path');
  const { default: fs } = await import('node:fs');
  const { readMachineConfig, writeMachineConfig } = await import('../../src/remote-control/machine-connection.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-contract-'));
  const env = { AGENTSAM_HOME: path.join(home, '.agentsam') };
  writeMachineConfig(fixture, home, env);
  const read = readMachineConfig(home, env);
  assert.deepEqual(read, fixture, 'the CLI round-trips every field, including the ones only it owns');
  // Fields the daemon requires to load the record.
  for (const key of ['server', 'connectionId', 'instanceId', 'credential']) assert.ok(read[key], `daemon requires ${key}`);
  fs.rmSync(home, { recursive: true, force: true });
});

test('pairing sends normalized identity from the collector, including hw model', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-identity-'));
  const env = { ...process.env, AGENTSAM_HOME: path.join(home, '.agentsam') };
  let requestBody;
  try {
    await pairThisMachine({
      server: 'https://agentsam.example.test', code: 'agsm-ABCD-EFGH-JKLM', home, env,
      collectIdentity: async () => ({ hostname: 'Sams-iMac', platform: 'macos', arch: 'arm64', model: 'iMac18,3' }),
      fetch: async (_url, init) => {
        requestBody = JSON.parse(init.body);
        return new Response(JSON.stringify({
          connectionId: 'conn_test', instanceId: 'tinst_test', credential: 'agsc_test', runtimeToken: 'c'.repeat(64),
        }), { status: 201, headers: { 'content-type': 'application/json' } });
      },
    });
    assert.deepEqual(
      [requestBody.hostname, requestBody.platform, requestBody.arch, requestBody.hwModel],
      ['Sams-iMac', 'macos', 'arm64', 'iMac18,3'],
    );
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('report and verify self-heal the saved instance id after an owner-confirmed merge', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-heal-'));
  const env = { ...process.env, AGENTSAM_HOME: path.join(home, '.agentsam') };
  try {
    const { cfg } = await pairThisMachine({
      server: 'https://agentsam.example.test', code: 'agsm-ABCD-EFGH-JKLM', home, env,
      collectIdentity: async () => ({}),
      fetch: async () => new Response(JSON.stringify({
        connectionId: 'conn_dup', instanceId: 'tinst_duplicate', credential: 'agsc_test', runtimeToken: 'd'.repeat(64),
      }), { status: 201, headers: { 'content-type': 'application/json' } }),
    });
    const survivorFetch = async () => new Response(JSON.stringify({
      ok: true, connectionId: 'conn_dup', instanceId: 'tinst_survivor', verified: true,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
    const verified = await verifyMachineCredential(cfg, { fetch: survivorFetch, home, env });
    assert.equal(verified.instanceId, 'tinst_survivor');
    assert.equal(readMachineConfig(home, env).instanceId, 'tinst_survivor');
    assert.equal(cfg.instanceId, 'tinst_survivor');
    // A report naming yet another survivor (second merge) heals again.
    await reportMachine(cfg, {
      home, env,
      fetch: async () => new Response(JSON.stringify({ ok: true, connectionId: 'conn_dup', instanceId: 'tinst_final' }),
        { status: 200, headers: { 'content-type': 'application/json' } }),
    });
    assert.equal(readMachineConfig(home, env).instanceId, 'tinst_final');
    assert.equal(readMachineConfig(home, env).credential, 'agsc_test', 'credential untouched by heal');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('one computer pairs several instances/accounts side by side (per-connection state)', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-multi-'));
  const env = { ...process.env, AGENTSAM_HOME: path.join(home, '.agentsam') };
  const pair = (server, connectionId, instanceId, credential, tokenChar) => pairThisMachine({
    server, code: 'agsm-XXXX', home, env, collectIdentity: async () => ({}),
    fetch: async () => new Response(JSON.stringify({
      connectionId, instanceId, credential, runtimeToken: tokenChar.repeat(64),
    }), { status: 201, headers: { 'content-type': 'application/json' } }),
  });
  try {
    const { listMachineConfigs, connectionConfigPath } = await import('../../src/remote-control/machine-connection.js');
    const { readDeviceIdentity } = await import('../../src/remote-control/device-identity.js');
    await pair('https://one.example.test', 'conn_one', 'tinst_one', 'agsc_one', 'a');
    const second = await pair('https://two.example.test', 'conn_two', 'tinst_two', 'agsc_two', 'b');

    // Both pairings coexist; the second did not overwrite the first.
    assert.equal(listMachineConfigs(home, env).length, 2);
    assert.equal(readMachineConfig(home, env, { connectionId: 'conn_one' }).credential, 'agsc_one');
    assert.equal(readMachineConfig(home, env, { instanceId: 'tinst_two' }).connectionId, 'conn_two');
    assert.equal(readMachineConfig(home, env, { server: 'https://two.example.test' }).connectionId, 'conn_two');
    assert.ok(fs.existsSync(connectionConfigPath('conn_one', home, env)));
    assert.ok(fs.existsSync(connectionConfigPath('conn_two', home, env)));
    assert.equal(second.file, connectionConfigPath('conn_two', home, env));

    // No selector = the default (first) pairing, mirrored to legacy machine.json.
    assert.equal(readMachineConfig(home, env).connectionId, 'conn_one');
    assert.equal(JSON.parse(fs.readFileSync(machineConfigPath(home, env), 'utf8')).connectionId, 'conn_one');

    // Pairing the second instance did not re-point the device identity.
    assert.equal(readDeviceIdentity(home, env).instanceId, 'tinst_one');

    // A failed additional pairing rolls back only itself.
    await assert.rejects(pairThisMachine({
      server: 'https://three.example.test', code: 'agsm-XXXX', home, env, collectIdentity: async () => ({}),
      fetch: async () => new Response(JSON.stringify({
        connectionId: 'conn_three', instanceId: 'tinst_three', credential: 'agsc_three', runtimeToken: 'bad',
      }), { status: 201, headers: { 'content-type': 'application/json' } }),
    }), /valid agentsamd runtime token/);
    assert.equal(listMachineConfigs(home, env).length, 2);
    assert.ok(fs.existsSync(runtimeTokenPath(home, env)), 'runtime token survives a failed additional pairing');

    // Removing the default promotes the remaining pairing into the mirror and
    // keeps the token; removing the last one clears mirror and token.
    assert.equal(removeMachineConfig(home, env, { connectionId: 'conn_one' }), true);
    assert.equal(readMachineConfig(home, env).connectionId, 'conn_two');
    assert.equal(JSON.parse(fs.readFileSync(machineConfigPath(home, env), 'utf8')).connectionId, 'conn_two');
    assert.ok(fs.existsSync(runtimeTokenPath(home, env)));
    assert.equal(removeMachineConfig(home, env, { connectionId: 'conn_two' }), true);
    assert.equal(readMachineConfig(home, env), null);
    assert.equal(fs.existsSync(machineConfigPath(home, env)), false);
    assert.equal(fs.existsSync(runtimeTokenPath(home, env)), false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('logout of one connection leaves the other pairing working; output names the removed path', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-logout-'));
  const env = { ...process.env, AGENTSAM_HOME: path.join(home, '.agentsam') };
  try {
    const { writeMachineConfig, connectionConfigPath } = await import('../../src/remote-control/machine-connection.js');
    const { writeDeviceIdentity, readDeviceIdentity } = await import('../../src/remote-control/device-identity.js');
    writeMachineConfig({ server: 'https://one.example.test', connectionId: 'conn_one', instanceId: 'tinst_one', credential: 'agsc_one', endpointUrl: 'http://127.0.0.1:18765' }, home, env);
    writeMachineConfig({ server: 'https://two.example.test', connectionId: 'conn_two', instanceId: 'tinst_two', credential: 'agsc_two', endpointUrl: 'http://127.0.0.1:18765' }, home, env);
    writeDeviceIdentity({ instanceId: 'tinst_one', hostOrigin: 'https://one.example.test', name: 'test-mac' }, home, env);

    const { runRemote } = await import('../../src/commands/remote.js');
    const out = [];
    const revoked = [];
    const code = await runRemote(['--logout', '--connection', 'conn_one'], {
      home, env, interactive: false, write: (v) => out.push(v),
      authorityLoader: async () => ({ value: 'native-session', session: { host_origin: 'https://one.example.test' } }),
      studioRequestImpl: async (pathname) => { revoked.push(pathname); return {}; },
      runRuntimeImpl: async () => { throw new Error('runtime must keep running for the remaining pairing'); },
    });
    assert.equal(code, 0);
    assert.deepEqual(revoked, ['/api/machines/conn_one/revoke'], 'server-side revoke called for the selected connection');
    const text = out.join('');
    assert.match(text, /Logged out\. Saved credentials for conn_one/);
    assert.ok(text.includes(connectionConfigPath('conn_one', home, env)), 'output names the removed path');
    assert.match(text, /other pairing\(s\) on this computer were left untouched/);
    assert.match(text, /Device identity kept by design/);
    assert.equal(readMachineConfig(home, env, { connectionId: 'conn_one' }), null);
    assert.equal(readMachineConfig(home, env, { connectionId: 'conn_two' }).credential, 'agsc_two');
    assert.equal(readDeviceIdentity(home, env).instanceId, 'tinst_one', 'device identity survives logout');

    // --forget-device removes device.json too.
    const out2 = [];
    const code2 = await runRemote(['--logout', '--connection', 'conn_two', '--forget-device'], {
      home, env, interactive: false, write: (v) => out2.push(v),
      authorityLoader: async () => ({ value: 'native-session', session: { host_origin: 'https://two.example.test' } }),
      studioRequestImpl: async () => ({}),
      runRuntimeImpl: async () => 0,
    });
    assert.equal(code2, 0);
    assert.equal(readDeviceIdentity(home, env), null);
    assert.match(out2.join(''), /device identity forgotten/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('remote --help directs both modes to the SDK lifecycle command', async () => {
  const { runRemote } = await import('../../src/commands/remote.js');
  for (const consumerRemote of [true, false]) {
    const out = [];
    assert.equal(await runRemote(['--help'], { consumerRemote, write: (v) => out.push(v), env: {}, home: os.tmpdir() }), 0);
    const text = out.join('');
    const prefix = 'agentsam remote';
    assert.ok(!text.includes('agentsam-rc@latest remote'), 'never point enrollment at the MCP plugin');
    for (const flag of ['--logout', '--report', '--no-upload', '--no-persist-session', '--disable-no-sleep', '--debug', '--help', '--connection', '--forget-device']) {
      assert.ok(text.includes(flag), `help lists ${flag}`);
    }
    assert.ok(text.includes(`${prefix} --debug`), 'example uses our command spelling');
    assert.ok(text.includes(`${prefix} --logout`));
    assert.ok(text.includes(`${prefix} --report`));
  }
});

test('remote --report saves a redacted bundle without starting or signing in', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-report-'));
  const env = { ...process.env, AGENTSAM_HOME: path.join(home, '.agentsam'), AGENTSAM_API_KEY: 'aak_should_never_appear' };
  try {
    const { writeMachineConfig } = await import('../../src/remote-control/machine-connection.js');
    writeMachineConfig({ server: 'https://one.example.test', connectionId: 'conn_one', instanceId: 'tinst_one', credential: 'agsc_top_secret', endpointUrl: 'http://127.0.0.1:18765' }, home, env);
    const { runRemote } = await import('../../src/commands/remote.js');
    const out = [];
    assert.equal(await runRemote(['--report', '--no-upload'], { home, env, write: (v) => out.push(v), interactive: false }), 0);
    const text = out.join('');
    assert.match(text, /Diagnostics report saved:/);
    assert.match(text, /Not uploaded \(--no-upload\)/);
    const file = text.match(/Diagnostics report saved: (.+)/)[1].trim();
    const bundle = fs.readFileSync(file, 'utf8');
    assert.equal(bundle.includes('agsc_top_secret'), false, 'credential redacted');
    assert.equal(bundle.includes('aak_should_never_appear'), false, 'api key absent');
    assert.match(bundle, /conn_one/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('connect is idempotent and reconnect after disconnect/logout converges', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-reconnect-'));
  const env = { ...process.env, AGENTSAM_HOME: path.join(home, '.agentsam') };
  const pairFetch = async () => new Response(JSON.stringify({
    connectionId: 'conn_same', instanceId: 'tinst_same', credential: 'agsc_same', runtimeToken: 'e'.repeat(64),
  }), { status: 201, headers: { 'content-type': 'application/json' } });
  try {
    const { listMachineConfigs } = await import('../../src/remote-control/machine-connection.js');
    const pair = () => pairThisMachine({ server: 'https://one.example.test', code: 'agsm-XXXX', home, env, collectIdentity: async () => ({}), fetch: pairFetch });
    await pair();
    await pair(); // second connect: same connection, no duplicate record
    assert.equal(listMachineConfigs(home, env).length, 1);
    assert.equal(readMachineConfig(home, env).connectionId, 'conn_same');

    // Disconnect keeps the pairing; reconnecting needs no re-pair.
    const { runDisconnect } = await import('../../src/commands/runtime-connect.js');
    const out = [];
    assert.equal(await runDisconnect(['--yes'], { home, env, write: (v) => out.push(v), interactive: false, fetch: async () => new Response('{}', { status: 200 }) }), 0);
    assert.equal(readMachineConfig(home, env).connectionId, 'conn_same');

    // After logout removal, pairing again recreates cleanly, still one record.
    removeMachineConfig(home, env, { connectionId: 'conn_same' });
    assert.equal(readMachineConfig(home, env), null);
    await pair();
    assert.equal(listMachineConfigs(home, env).length, 1);
    assert.equal(readMachineConfig(home, env).credential, 'agsc_same');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
