import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { controllerDeviceName, controllerPairingStatus as status, issueControllerPairing as issue, redeemControllerPairing as redeem, hasControllerGrant, listControllerGrants, revokeControllerGrant, authorizeControllerTarget } from './controller-pairing.js';

const issueControllerPairing = (db,account,machines,id,now) => issue(db,account,machines,id,now,'issuer-session');
const redeemControllerPairing = (db,account,machines,code,now,device) => redeem(db,account,machines,code,now,device,'controller-session');
const controllerPairingStatus = (db,account,code,now) => status(db,account,code,now,'issuer-session');

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE oauth_state_nonces (
    id TEXT PRIMARY KEY, tenant_id TEXT, user_id TEXT, provider TEXT NOT NULL,
    state_hash TEXT NOT NULL, metadata_json TEXT DEFAULT '{}', expires_at INTEGER NOT NULL,
    consumed_at INTEGER, created_at INTEGER DEFAULT (unixepoch())
  );`);
  sqlite.exec(readFileSync(new URL('../migrations/1503_controller_session_grants.sql', import.meta.url),'utf8'));
  const db = { async batch(statements) { sqlite.exec('BEGIN'); try {const results=statements.map(s=>s.run());sqlite.exec('COMMIT');return results;}catch(e){sqlite.exec('ROLLBACK');throw e;} }, prepare(sql) { const stmt = sqlite.prepare(sql); return { bind(...args) {
    return { first: () => stmt.get(...args) || null, all: () => ({results:stmt.all(...args)}), run: () => ({meta:{changes:stmt.run(...args).changes}}) };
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

test('grants are scoped to controller session, host and account; revocation takes effect', async t => {
  const {db,sqlite,machines}=fixture(t);
  const {code}=await issueControllerPairing(db,'a',machines,'conn_a',100);
  await assert.rejects(redeem(db,'a',machines,code,101,'Mac','issuer-session'),{code:'controller_distinct_device_required'});
  await redeemControllerPairing(db,'a',machines,code,101,'iPhone');
  assert.equal(await hasControllerGrant(db,'a','controller-session','conn_a'),true);
  assert.equal(await hasControllerGrant(db,'a','stranger','conn_a'),false);
  assert.equal(await hasControllerGrant(db,'b','controller-session','conn_a'),false);
  assert.equal(await hasControllerGrant(db,'a','controller-session','conn_b'),false);
  const target={id:'conn_a',runtime_adapter:'agentsamd',substrate:'host'};
  await authorizeControllerTarget(db,'a',{id:'controller-session',type:'browser'},target);
  await assert.rejects(authorizeControllerTarget(db,'a',{id:'stranger',type:'browser'},target),{code:'controller_pairing_required'});
  const [grant]=await listControllerGrants(db,'a','issuer-session');
  assert.equal(grant.device_name,'iPhone');assert.equal(grant.current,false);
  assert.equal((await listControllerGrants(db,'a','controller-session'))[0].current,true);
  assert.deepEqual(await listControllerGrants(db,'a','stranger'),[]);
  assert.equal((await listControllerGrants(db,'a','new-desktop',true)).length,1);
  await assert.rejects(revokeControllerGrant(db,'a','stranger',grant.id,102),{code:'controller_grant_not_found'});
  await revokeControllerGrant(db,'a','issuer-session',grant.id,102);
  await assert.rejects(authorizeControllerTarget(db,'a',{id:'controller-session',type:'browser'},target),{code:'controller_pairing_required'});
  assert.equal(sqlite.prepare('SELECT revoked_at FROM agentsam_controller_grants').get().revoked_at,102);
});

test('repeated guesses are throttled per signed-in session', async t => {
  const {db,machines}=fixture(t);
  for(let i=0;i<10;i++) await assert.rejects(redeemControllerPairing(db,'a',machines,'00000000',100),{code:'controller_code_invalid_or_expired'});
  await assert.rejects(redeemControllerPairing(db,'a',machines,'00000000',100),{code:'controller_rate_limited'});
  const {code}=await issueControllerPairing(db,'a',machines,'conn_a',161);
  await redeemControllerPairing(db,'a',machines,code,161,'Phone');
  assert.equal(await hasControllerGrant(db,'a','controller-session','conn_a'),true);
});
