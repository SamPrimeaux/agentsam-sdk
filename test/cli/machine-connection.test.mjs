import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pairThisMachine, machineConfigPath, runtimeTokenPath, removeMachineConfig } from '../../src/remote-control/machine-connection.js';

test('machine pairing stores the server-issued daemon token locally and never sends a local token to the server', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-pair-'));
  const runtimeToken = 'a'.repeat(64);
  let requestBody;
  try {
    const result = await pairThisMachine({
      server: 'https://agentsam.example.test',
      code: 'agsm-ABCD-EFGH-JKLM',
      home,
      fetch: async (_url, init) => {
        requestBody = JSON.parse(init.body);
        return new Response(JSON.stringify({
          connectionId: 'conn_test', instanceId: 'tinst_test', credential: 'agsc_test', runtimeToken,
          endpointUrl: null,
        }), { status: 201, headers: { 'content-type': 'application/json' } });
      },
    });
    assert.equal(requestBody.runtimeToken, undefined);
    assert.equal(fs.readFileSync(runtimeTokenPath(home), 'utf8').trim(), runtimeToken);
    assert.equal(fs.readFileSync(machineConfigPath(home), 'utf8').includes(runtimeToken), false);
    assert.equal(fs.statSync(runtimeTokenPath(home)).mode & 0o777, 0o600);
    assert.equal(result.cfg.connectionId, 'conn_test');
    assert.equal(result.tokenFile, runtimeTokenPath(home));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('machine pairing refuses a missing or malformed daemon token from the server', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-machine-pair-invalid-'));
  try {
    await assert.rejects(pairThisMachine({
      server: 'https://agentsam.example.test', code: 'agsm-ABCD-EFGH-JKLM', home,
      fetch: async () => new Response(JSON.stringify({
        connectionId: 'conn_test', instanceId: 'tinst_test', credential: 'agsc_test', runtimeToken: 'not-a-token',
      }), { status: 201, headers: { 'content-type': 'application/json' } }),
    }), /valid agentsamd runtime token/);
    assert.equal(fs.existsSync(machineConfigPath(home)), false);
    assert.equal(fs.existsSync(runtimeTokenPath(home)), false);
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
