import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { controllerDeviceName, controllerPairingStatus, issueControllerPairing, redeemControllerPairing } from './controller-pairing.js';

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE oauth_state_nonces (
    id TEXT PRIMARY KEY, tenant_id TEXT, user_id TEXT, provider TEXT NOT NULL,
    state_hash TEXT NOT NULL, metadata_json TEXT DEFAULT '{}', expires_at INTEGER NOT NULL,
    consumed_at INTEGER, created_at INTEGER DEFAULT (unixepoch())
  );`);
  const db = { prepare(sql) { const stmt = sqlite.prepare(sql); return { bind(...args) {
    return { first: () => stmt.get(...args) || null, run: () => stmt.run(...args) };
  } }; } };
  const machines = [{ instanceId: 'host-a', name: 'Mac', substrate: 'host', connections: [
    { connectionId: 'conn_a', runtimeAdapter: 'agentsamd', isActive: true, activeCredentials: 1, endpointUrl: 'https://host.example' },
  ] }];
  return { db, sqlite, machines };
}

test('eight digits, hashed storage, same account, single-use atomic redemption', async t => {
  const { db, sqlite, machines } = fixture(t);
  const issued = await issueControllerPairing(db, 'account-a', machines, 'conn_a', 100);
  assert.match(issued.code, /^\d{8}$/);
  assert.equal(issued.expiresAt, 400);
  const row = sqlite.prepare('SELECT * FROM oauth_state_nonces').get();
  assert.equal(row.state_hash.length, 64);
  assert.notEqual(row.state_hash, issued.code);
  assert.ok(!row.metadata_json.includes(issued.code));
  await assert.rejects(redeemControllerPairing(db, 'account-b', machines, issued.code, 101), { code: 'controller_code_invalid_or_expired' });
  const attempts = await Promise.allSettled([
    redeemControllerPairing(db, 'account-a', machines, issued.code, 102),
    redeemControllerPairing(db, 'account-a', machines, issued.code.slice(0,4)+'-'+issued.code.slice(4), 102),
  ]);
  assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1);
  assert.deepEqual(attempts.find(a => a.status === 'fulfilled').value, { instanceId: 'host-a', connectionId: 'conn_a', name: 'Mac' });
  assert.equal(sqlite.prepare('SELECT consumed_at FROM oauth_state_nonces').get().consumed_at, 102);
});
test('expired, invalid or disabled host cannot be linked', async t => {
  const { db, machines } = fixture(t);
  const issued = await issueControllerPairing(db, 'account-a', machines, 'conn_a', 100);
  await assert.rejects(redeemControllerPairing(db, 'account-a', machines, issued.code, 400), { code: 'controller_code_invalid_or_expired' });
  await assert.rejects(redeemControllerPairing(db, 'account-a', machines, '123', 101), { code: 'controller_code_invalid' });
  machines[0].connections[0].isActive = false;
  await assert.rejects(redeemControllerPairing(db, 'account-a', machines, issued.code, 101), { code: 'controller_host_unavailable' });
  await assert.rejects(issueControllerPairing(db, 'account-a', machines, 'conn_a', 101), { code: 'controller_host_unavailable' });
});
test('non-enrolled, legacy or local-only connections are not controller targets', async t => {
  const { db, machines } = fixture(t);
  const connection = machines[0].connections[0];
  for (const patch of [{ activeCredentials: 0 }, { endpointUrl: null }, { runtimeAdapter: 'execos_legacy' }]) {
    await assert.rejects(issueControllerPairing(db, 'account-a', [{ ...machines[0], connections: [{ ...connection, ...patch }] }], 'conn_a', 100), { code: 'controller_host_unavailable' });
  }
});

test('the computer showing the code learns which device connected, for its own account only', async t => {
  const { db, machines } = fixture(t);
  const { code } = await issueControllerPairing(db, 'account-a', machines, 'conn_a', 100);
  assert.deepEqual(await controllerPairingStatus(db, 'account-a', code, 101), { status: 'waiting', device: null });
  assert.equal((await controllerPairingStatus(db, 'account-a', code, 400)).status, 'expired');
  await redeemControllerPairing(db, 'account-a', machines, code, 102, controllerDeviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X)'));
  assert.deepEqual(await controllerPairingStatus(db, 'account-a', code, 103), { status: 'connected', device: 'iPhone' });
  assert.deepEqual(await controllerPairingStatus(db, 'account-b', code, 103), { status: 'expired', device: null });
  assert.equal(controllerDeviceName(null), 'Another device');
});

test('an enrolled VM can be a target; a container cannot', async t => {
  const { db, machines } = fixture(t);
  assert.equal((await issueControllerPairing(db, 'account-a', [{ ...machines[0], substrate: 'vm' }], 'conn_a', 100)).connectionId, 'conn_a');
  await assert.rejects(issueControllerPairing(db, 'account-a', [{ ...machines[0], substrate: 'container' }], 'conn_a', 100), { code: 'controller_host_unavailable' });
});
