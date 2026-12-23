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
