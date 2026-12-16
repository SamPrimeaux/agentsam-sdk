import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pairThisMachine, readMachineConfig } from '../../../src/remote-control/machine-connection.js';
import { readDeviceIdentity } from '../../../src/remote-control/device-identity.js';

test('pairing saves the existing iMac identity and its separate connection', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-existing-device-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const result = await pairThisMachine({
    home, env: {}, server: 'https://studio.example.test', code: 'test-code',
    fetch: async () => Response.json({
      ok: true, instanceId: 'tinst_sams_imac', connectionId: 'conn_agentsamd',
      credential: 'test-credential', runtimeToken: 'a'.repeat(64),
    }, { status: 201 }),
  });
  assert.equal(readDeviceIdentity(home, {}).instanceId, 'tinst_sams_imac');
  assert.equal(readMachineConfig(home, {}).connectionId, 'conn_agentsamd');
  assert.equal(fs.readFileSync(result.tokenFile, 'utf8').trim(), 'a'.repeat(64));
});
