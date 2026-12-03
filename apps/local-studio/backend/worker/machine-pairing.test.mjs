import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  mintMachineEnrollment, redeemMachineEnrollment, authenticateMachine, listMachines,
  updateMachine, rotateMachineCredential, revokeMachineCredentials, removeMachine, setMachineTunnel, reportMachine,
} from './machine-pairing.js';

const migration = readFileSync(new URL('../migrations/1405_local_studio_terminal_schema_alignment.sql', import.meta.url), 'utf8');

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE tenants(id TEXT PRIMARY KEY); CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT); CREATE TABLE cloud_provider_connections (id TEXT PRIMARY KEY, owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed')));");
  sqlite.exec(migration);
  sqlite.exec("INSERT INTO accounts(id) VALUES ('acct-a'),('acct-b')");
  const DB = {
    prepare(sql) {
      const stmt = sqlite.prepare(sql); let params = [];
      const b = {
        bind(...v) { params = v; return b; }, first() { return stmt.get(...params) || null; },
        all() { return { results: stmt.all(...params) }; },
        run() { const r = stmt.run(...params); return { success: true, meta: { changes: r.changes } }; },
      };
      return b;
    },
    async batch(list) {
      const out = []; sqlite.exec('BEGIN');
      try { for (const s of list) out.push(s.run()); sqlite.exec('COMMIT'); } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
      return out;
    },
  };
  return { sqlite, env: { DB } };
}

test('mint creates an inactive machine shell, a hashed one-time code, and the first machine becomes default', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Studio Mac' });
  assert.match(minted.code, /^agsm-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const stored = sqlite.prepare('SELECT token_hash FROM terminal_enrollment_tokens').get();
  assert.notEqual(stored.token_hash, minted.code);
  assert.equal(stored.token_hash.length, 64);
  const [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.name, 'Studio Mac');
  assert.equal(machine.isActive, false);
  assert.equal(machine.isDefault, true);
  assert.equal(machine.status, 'provisioning');
  const second = await mintMachineEnrollment(env, 'acct-a', {});
  assert.equal((await listMachines(env, 'acct-a')).find(m => m.connectionId === second.connectionId).isDefault, false);
});

test('redeem works once, activates the machine, stores only a credential hash, and the credential authenticates', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, {
    code: minted.code, hostname: 'sams-mac', platform: 'darwin', arch: 'arm64', endpointUrl: 'http://127.0.0.1:7421/',
    capabilities: { exec: true, tunnel: ['cloudflared'] },
  });
  assert.match(paired.credential, /^agsc_/);
  assert.equal(paired.endpointUrl, 'http://127.0.0.1:7421');
  const rows = sqlite.prepare('SELECT credential_hash,prefix FROM terminal_connection_credentials').all();
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].credential_hash, paired.credential);
  const [machine] = await listMachines(env, 'acct-a');
  assert.deepEqual([machine.isActive, machine.status, machine.transport, machine.hostname], [true, 'ready', 'direct_https', 'sams-mac']);
  assert.deepEqual(machine.capabilities, { exec: true, tunnel: ['cloudflared'] });
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code }), { code: 'machine_code_invalid_or_used' });
  assert.deepEqual(await authenticateMachine(env, paired.credential), { accountId: 'acct-a', connectionId: minted.connectionId });
  assert.equal(await authenticateMachine(env, 'agsc_wrong'), null);
});

test('expired and unknown codes are rejected and bad endpoints never pair', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', {});
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'ftp://x' }), { code: 'machine_endpoint_invalid' });
  sqlite.prepare('UPDATE terminal_enrollment_tokens SET expires_at=1').run();
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code }), { code: 'machine_code_invalid_or_used' });
  await assert.rejects(redeemMachineEnrollment(env, { code: 'agsm-NOPE-NOPE-NOPE' }), { code: 'machine_code_invalid_or_used' });
  await assert.rejects(redeemMachineEnrollment(env, {}), { code: 'machine_code_required' });
});

test('control operations are account-scoped: update, default, rotate, revoke, tunnel, remove', async () => {
  const { sqlite, env } = fixture();
  const a = await mintMachineEnrollment(env, 'acct-a', { name: 'A1' });
  const b = await mintMachineEnrollment(env, 'acct-a', { name: 'A2' });
  const paired = await redeemMachineEnrollment(env, { code: a.code, endpointUrl: 'http://127.0.0.1:7421' });
  await assert.rejects(updateMachine(env, 'acct-b', a.connectionId, { name: 'x' }), { code: 'machine_not_found' });
  await updateMachine(env, 'acct-a', b.connectionId, { name: 'Renamed', priority: 5, isDefault: true });
  const machines = await listMachines(env, 'acct-a');
  const renamed = machines.find(m => m.connectionId === b.connectionId);
  assert.deepEqual([renamed.name, renamed.priority, renamed.isDefault], ['Renamed', 5, true]);
  assert.equal(machines.filter(m => m.isDefault).length, 1);
  await assert.rejects(updateMachine(env, 'acct-a', a.connectionId, { priority: -1 }), { code: 'machine_priority_invalid' });

  const rotated = await rotateMachineCredential(env, 'acct-a', a.connectionId);
  assert.equal(await authenticateMachine(env, paired.credential), null);
  assert.ok(await authenticateMachine(env, rotated.credential));
  await revokeMachineCredentials(env, 'acct-a', a.connectionId);
  assert.equal(await authenticateMachine(env, rotated.credential), null);
  assert.equal((await listMachines(env, 'acct-a')).find(m => m.connectionId === a.connectionId).activeCredentials, 0);

  await assert.rejects(setMachineTunnel(env, 'acct-a', a.connectionId, { publicUrl: 'http://insecure.example' }), { code: 'machine_tunnel_url_invalid' });
  const set = await setMachineTunnel(env, 'acct-a', a.connectionId, { provider: 'cloudflared', publicUrl: 'https://abc.trycloudflare.com' });
  assert.equal(set.tunnel.publicUrl, 'https://abc.trycloudflare.com');
  assert.equal((await listMachines(env, 'acct-a')).find(m => m.connectionId === a.connectionId).tunnel.provider, 'cloudflared');
  assert.equal((await setMachineTunnel(env, 'acct-a', a.connectionId, null)).tunnel, null);

  await removeMachine(env, 'acct-a', a.connectionId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_instances').get().n, 1);
});

test('a paired daemon reports a heartbeat and the tunnel it started; a revoked credential cannot report', async () => {
  const { env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'http://127.0.0.1:18765' });
  await reportMachine(env, paired.credential, { tunnel: { provider: 'cloudflared', publicUrl: 'https://quiet-river.trycloudflare.com' } });
  let [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.health, 'healthy');
  assert.equal(machine.tunnel.publicUrl, 'https://quiet-river.trycloudflare.com');
  await reportMachine(env, paired.credential, { tunnel: null });
  [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.tunnel, null);
  await revokeMachineCredentials(env, 'acct-a', minted.connectionId);
  await assert.rejects(reportMachine(env, paired.credential, {}), { code: 'machine_credential_invalid' });
});
