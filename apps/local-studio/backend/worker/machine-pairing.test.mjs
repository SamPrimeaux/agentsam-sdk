import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { resolveAccountCredentialById } from '../../../../packages/agentsam-vault/src/runtime/account-resolver.js';
import {
  mintMachineEnrollment, redeemMachineEnrollment, authenticateMachine, listMachines,
  updateMachine, rotateMachineCredential, revokeMachineCredentials, removeMachine, setMachineTunnel, reportMachine,
} from './machine-pairing.js';

const migration = readFileSync(new URL('../migrations/1405_local_studio_terminal_schema_alignment.sql', import.meta.url), 'utf8');

const noExpiryMigration = readFileSync(new URL('../migrations/1487_terminal_enrollment_tokens_no_expiry.sql', import.meta.url), 'utf8');

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE tenants(id TEXT PRIMARY KEY); CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT); CREATE TABLE cloud_provider_connections (id TEXT PRIMARY KEY, owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed')));");
  sqlite.exec(migration);
  sqlite.exec(noExpiryMigration);
  sqlite.exec(readFileSync(new URL('../migrations/1489_agentsam_remote_sessions.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/1457_agentsamd_vault_service.sql', import.meta.url), 'utf8'));
  sqlite.exec("CREATE TABLE user_secrets (id TEXT PRIMARY KEY,account_id TEXT NOT NULL,secret_name TEXT NOT NULL,secret_value_encrypted TEXT NOT NULL,secret_type TEXT,kind TEXT,description TEXT,service_name TEXT REFERENCES agentsam_service_registry(service_name),is_active INTEGER,scopes_json TEXT,created_at INTEGER,updated_at INTEGER,metadata_json TEXT,expires_at INTEGER,UNIQUE(account_id,secret_name,service_name)); INSERT INTO accounts(id) VALUES ('acct-a'),('acct-b')");
  const runtimeCalls = [];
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
  const env = {
    DB,
    VAULT_MASTER_KEY: 'v1.' + Buffer.alloc(32, 7).toString('base64'),
    RUNTIME_FETCH: async (url, init) => {
      runtimeCalls.push({ url: String(url), init });
      return new Response(null, { status: 204 });
    },
  };
  return { sqlite, env, runtimeCalls };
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
  assert.equal(machine.provider, 'agentsam');
  assert.equal(machine.substrate, 'host');
  assert.equal(machine.providerProduct, 'agentsamd');
  assert.equal(machine.executionLane, 'local');
  const second = await mintMachineEnrollment(env, 'acct-a', { name: 'Build VM', executionLane: 'remote', substrate: 'vm' });
  const machines = await listMachines(env, 'acct-a');
  const remote = machines.find(m => m.connectionId === second.connectionId);
  assert.equal(remote.executionLane, 'remote');
  assert.equal(remote.substrate, 'vm');
  assert.equal(remote.isDefault, true);
  const third = await mintMachineEnrollment(env, 'acct-a', { name: 'Build container', executionLane: 'remote', substrate: 'container' });
  assert.equal((await listMachines(env, 'acct-a')).find(m => m.connectionId === third.connectionId).isDefault, false);
});

test('adding the AgentSam daemon to an existing machine reuses its instance identity and does not create a duplicate device', async () => {
  const { sqlite, env } = fixture();
  const instanceId = 'tinst_existing_mac';
  sqlite.prepare(`INSERT INTO terminal_instances(id,account_id,name,provider,substrate,provider_product,status,metadata_json)
    VALUES (?,?,'Example Workstation','execos','host','execos','ready','{}')`).run(instanceId, 'acct-a');
  sqlite.prepare(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,auth_mode,is_default,is_active,priority,provider_metadata_json)
    VALUES ('conn_mac_execos','acct-a',?,'Example Workstation','execos_legacy','user_hosted_tunnel','platform_bridge',1,1,10,'{}')`).run(instanceId);
  const enrollment = await mintMachineEnrollment(env, 'acct-a', {
    instanceId, name: 'Example Workstation', executionLane: 'local', substrate: 'host',
  });
  assert.equal(enrollment.instanceId, instanceId);
  assert.equal(enrollment.attachedToExistingMachine, true);
  assert.notEqual(enrollment.connectionId, 'conn_mac_execos');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_instances WHERE account_id=?').get('acct-a').n, 1);
  const connections = sqlite.prepare('SELECT id,runtime_adapter FROM terminal_connections WHERE account_id=? ORDER BY id').all('acct-a');
  assert.deepEqual(connections.map(row => row.runtime_adapter).sort(), ['agentsamd', 'execos_legacy']);
  const [groupedMachine] = await listMachines(env, 'acct-a');
  assert.equal(groupedMachine.instanceId, instanceId);
  assert.equal(groupedMachine.connectionId, enrollment.connectionId);
  assert.deepEqual(groupedMachine.connections.map(connection => connection.runtimeAdapter).sort(), ['agentsamd', 'execos_legacy']);
  assert.equal((await listMachines(env, 'acct-a')).length, 1);
  await assert.rejects(mintMachineEnrollment(env, 'acct-b', { instanceId }), { code: 'machine_not_found' });
});

test('redeem provisions a Vault runtime token without inventing a transport when no public endpoint exists', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, {
    code: minted.code, hostname: 'sams-mac', platform: 'darwin', arch: 'arm64', endpointUrl: 'http://127.0.0.1:7421/',
    capabilities: { exec: true, tunnel: ['cloudflared'] },
  });
  assert.match(paired.credential, /^agsc_/);
  assert.match(paired.runtimeToken, /^[a-f0-9]{64}$/);
  assert.equal(paired.endpointUrl, null);
  const rows = sqlite.prepare('SELECT credential_hash,prefix FROM terminal_connection_credentials').all();
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].credential_hash, paired.credential);
  const [machine] = await listMachines(env, 'acct-a');
  assert.deepEqual([machine.isActive, machine.status, machine.transport, machine.hostname], [false, 'ready', 'pairing', 'sams-mac']);
  const connection = sqlite.prepare('SELECT credential_ref FROM terminal_connections WHERE id=?').get(minted.connectionId);
  assert.match(connection.credential_ref, /^usec_/);
  const vaultSecret = sqlite.prepare('SELECT secret_value_encrypted,service_name,secret_name,metadata_json FROM user_secrets WHERE id=?').get(connection.credential_ref);
  assert.notEqual(vaultSecret.secret_value_encrypted, paired.runtimeToken);
  assert.equal(vaultSecret.service_name, 'agentsamd');
  assert.equal(JSON.parse(vaultSecret.metadata_json).purpose, 'terminal.runtime');
  const resolved = await resolveAccountCredentialById({ env, accountId: 'acct-a', credentialId: connection.credential_ref, purpose: 'terminal.runtime' });
  assert.equal(resolved.value, paired.runtimeToken);
  assert.deepEqual(machine.capabilities, { exec: true, tunnel: ['cloudflared'] });
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code }), { code: 'machine_code_invalid_or_used' });
  assert.deepEqual(await authenticateMachine(env, paired.credential), { accountId: 'acct-a', connectionId: minted.connectionId });
  assert.equal(await authenticateMachine(env, 'agsc_wrong'), null);
});

test('machine updates persist execution lanes and move the default within that lane', async () => {
  const { env, sqlite } = fixture();
  const local = await mintMachineEnrollment(env, 'acct-a', { name: 'Example Workstation', executionLane: 'local', substrate: 'host' });
  const remote = await mintMachineEnrollment(env, 'acct-a', { name: 'IAM Tunnel VM', executionLane: 'remote', substrate: 'vm' });
  await updateMachine(env, 'acct-a', local.connectionId, { executionLane: 'remote', isDefault: true });
  const machines = await listMachines(env, 'acct-a');
  const updatedLocal = machines.find(machine => machine.connectionId === local.connectionId);
  const existingRemote = machines.find(machine => machine.connectionId === remote.connectionId);
  assert.equal(updatedLocal.executionLane, 'remote');
  assert.equal(updatedLocal.isDefault, true);
  assert.equal(existingRemote.isDefault, false);
  sqlite.close();
});

test('expired, unknown, malformed, and private endpoints are rejected', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', {});
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'ftp://x' }), { code: 'machine_endpoint_invalid' });
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'https://10.0.0.5' }), { code: 'machine_endpoint_not_public' });
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'https://machine.local' }), { code: 'machine_endpoint_not_public' });
  sqlite.prepare('UPDATE terminal_enrollment_tokens SET expires_at=1').run();
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code }), { code: 'machine_code_invalid_or_used' });
  await assert.rejects(redeemMachineEnrollment(env, { code: 'agsm-NOPE-NOPE-NOPE' }), { code: 'machine_code_invalid_or_used' });
  await assert.rejects(redeemMachineEnrollment(env, {}), { code: 'machine_code_required' });
});

test('machine controls are account-scoped and rotation requires a fresh pairing', async () => {
  const { sqlite, env, runtimeCalls } = fixture();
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
  await assert.rejects(updateMachine(env, 'acct-a', a.connectionId, { isActive: true }), { code: 'machine_runtime_not_configured' });
  assert.deepEqual({ ...sqlite.prepare('SELECT transport,is_active FROM terminal_connections WHERE id=?').get(a.connectionId) }, { transport: 'pairing', is_active: 0 });

  await setMachineTunnel(env, 'acct-a', a.connectionId, { provider: 'cloudflared', publicUrl: 'https://a.trycloudflare.com' });
  const oldRef = sqlite.prepare('SELECT credential_ref FROM terminal_connections WHERE id=?').get(a.connectionId).credential_ref;
  sqlite.prepare("UPDATE terminal_connections SET runtime_adapter='execos_legacy' WHERE id=?").run(a.connectionId);
  const rotated = await rotateMachineCredential(env, 'acct-a', a.connectionId);
  assert.match(rotated.code, /^agsm-/);
  // Pairing a replacement is non-disruptive: the old daemon remains usable
  // until the new daemon successfully redeems the one-time code.
  assert.deepEqual(await authenticateMachine(env, paired.credential), { accountId: 'acct-a', connectionId: a.connectionId });
  assert.equal(sqlite.prepare('SELECT is_active FROM user_secrets WHERE id=?').get(oldRef).is_active, 1);
  assert.equal(sqlite.prepare('SELECT credential_ref,is_active,endpoint_url FROM terminal_connections WHERE id=?').get(a.connectionId).credential_ref, oldRef);
  assert.equal(sqlite.prepare('SELECT status FROM terminal_instances WHERE id=?').get(a.instanceId).status, 'ready');
  assert.equal(runtimeCalls.length, 0);

  const rePaired = await redeemMachineEnrollment(env, { code: rotated.code, endpointUrl: 'http://127.0.0.1:7421' });
  assert.notEqual(rePaired.runtimeToken, paired.runtimeToken);
  assert.ok(await authenticateMachine(env, rePaired.credential));
  assert.equal(await authenticateMachine(env, paired.credential), null);
  assert.equal(sqlite.prepare('SELECT is_active FROM user_secrets WHERE id=?').get(oldRef).is_active, 0);
  assert.equal(sqlite.prepare('SELECT runtime_adapter FROM terminal_connections WHERE id=?').get(a.connectionId).runtime_adapter, 'agentsamd');
  assert.equal(runtimeCalls.at(-1).url, 'https://a.trycloudflare.com/v1/auth/revoke');
  assert.equal(runtimeCalls.at(-1).init.headers['X-Agentsamd-Token'] !== undefined, true);
  await setMachineTunnel(env, 'acct-a', a.connectionId, { provider: 'cloudflared', publicUrl: 'https://a.trycloudflare.com' });

  const nextRef = sqlite.prepare('SELECT credential_ref FROM terminal_connections WHERE id=?').get(a.connectionId).credential_ref;
  await setMachineTunnel(env, 'acct-a', a.connectionId, { provider: 'cloudflared', publicUrl: 'https://a.trycloudflare.com' });
  const revoked = await revokeMachineCredentials(env, 'acct-a', a.connectionId);
  assert.equal(revoked.remoteRevoked, true);
  assert.equal(await authenticateMachine(env, rePaired.credential), null);
  assert.equal(sqlite.prepare('SELECT is_active FROM user_secrets WHERE id=?').get(nextRef).is_active, 0);
  assert.equal(sqlite.prepare('SELECT status FROM terminal_instances WHERE id=?').get(a.instanceId).status, 'offline');
  await assert.rejects(reportMachine(env, rePaired.credential, {}), { code: 'machine_credential_invalid' });

  await redeemMachineEnrollment(env, { code: (await rotateMachineCredential(env, 'acct-a', a.connectionId)).code });
  const finalRef = sqlite.prepare('SELECT credential_ref FROM terminal_connections WHERE id=?').get(a.connectionId).credential_ref;
  await removeMachine(env, 'acct-a', a.connectionId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials').get().n, 0);
  assert.equal(sqlite.prepare('SELECT is_active FROM user_secrets WHERE id=?').get(finalRef).is_active, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_instances').get().n, 1);
});

test('removing or revoking the AgentSam transport never deletes or takes offline a machine that still has ExecOS', async () => {
  const { sqlite, env } = fixture();
  const instanceId = 'tinst_shared_mac';
  sqlite.prepare(`INSERT INTO terminal_instances(id,account_id,name,provider,substrate,provider_product,status,metadata_json)
    VALUES (?,?,'Example Workstation','execos','host','execos','ready','{}')`).run(instanceId, 'acct-a');
  sqlite.prepare(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,auth_mode,is_default,is_active,priority,provider_metadata_json)
    VALUES ('conn_execos_shared','acct-a',?,'Example Workstation','execos_legacy','user_hosted_tunnel','platform_bridge',1,1,10,'{}')`).run(instanceId);
  const enrollment = await mintMachineEnrollment(env, 'acct-a', { instanceId, name: 'Example Workstation' });
  const paired = await redeemMachineEnrollment(env, { code: enrollment.code, hostname: 'sams-mac' });
  await revokeMachineCredentials(env, 'acct-a', enrollment.connectionId);
  assert.equal(sqlite.prepare('SELECT status FROM terminal_instances WHERE id=?').get(instanceId).status, 'ready');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_connections WHERE id=?').get('conn_execos_shared').n, 1);
  assert.equal(await authenticateMachine(env, paired.credential), null);

  const second = await mintMachineEnrollment(env, 'acct-a', { instanceId, name: 'Example Workstation' });
  await redeemMachineEnrollment(env, { code: second.code, hostname: 'sams-mac' });
  await removeMachine(env, 'acct-a', second.connectionId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_instances WHERE id=?').get(instanceId).n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_connections WHERE id=?').get('conn_execos_shared').n, 1);
});

test('daemon heartbeat updates tunnel state and marks a disconnected tunnel unavailable without deleting its machine', async () => {
  const { env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'http://127.0.0.1:18765' });
  await reportMachine(env, paired.credential, { tunnel: { provider: 'cloudflared', publicUrl: 'https://quiet-river.trycloudflare.com' } });
  let [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.health, 'unknown');
  assert.equal(machine.tunnel.publicUrl, 'https://quiet-river.trycloudflare.com');
  assert.equal(machine.endpointUrl, 'https://quiet-river.trycloudflare.com');
  assert.equal(machine.isActive, true);
  await reportMachine(env, paired.credential, { tunnel: null });
  [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.tunnel, null);
  assert.equal(machine.endpointUrl, null);
  assert.equal(machine.isActive, false);
  assert.equal(machine.transport, 'pairing');
  assert.equal(machine.health, 'unreachable');
  await revokeMachineCredentials(env, 'acct-a', minted.connectionId);
  await assert.rejects(reportMachine(env, paired.credential, {}), { code: 'machine_credential_invalid' });
});


test('server revocation still disables a machine when its endpoint is offline', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', {});
  const paired = await redeemMachineEnrollment(env, { code: minted.code });
  await setMachineTunnel(env, 'acct-a', minted.connectionId, { provider: 'cloudflared', publicUrl: 'https://offline.trycloudflare.com' });
  env.RUNTIME_FETCH = async () => { throw new Error('tunnel unavailable'); };
  const result = await revokeMachineCredentials(env, 'acct-a', minted.connectionId);
  assert.equal(result.remoteRevoked, false);
  assert.equal(await authenticateMachine(env, paired.credential), null);
  const [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.isActive, false);
  assert.equal(machine.endpointUrl, null);
});

test('machine enrollment rejects unsupported execution lanes and substrates', async () => {
  const { env } = fixture();
  await assert.rejects(mintMachineEnrollment(env, 'acct-a', { executionLane: 'unknown' }), { code: 'machine_execution_lane_invalid' });
  await assert.rejects(mintMachineEnrollment(env, 'acct-a', { substrate: 'bare-metal-cloud' }), { code: 'machine_substrate_invalid' });
  await assert.rejects(mintMachineEnrollment(env, 'acct-a', { executionLane: 'sandbox' }), { code: 'machine_sandbox_requires_isolated_substrate' });
  const enrollment = await mintMachineEnrollment(env, 'acct-a', { executionLane: 'sandbox', substrate: 'container' });
  const [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.connectionId, enrollment.connectionId);
  assert.equal(machine.executionLane, 'sandbox');
  assert.equal(machine.substrate, 'container');
});

test('a stopped optional tunnel cannot clear a separately configured HTTPS endpoint', async () => {
  const { env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Independent host' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'https://independent.example.com' });
  await reportMachine(env, paired.credential, { tunnel: null });
  const [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.endpointUrl, 'https://independent.example.com');
  assert.equal(machine.isActive, true);
  assert.equal(machine.transport, 'direct_https');
});

test('multiple agentsamd runtimes share one machine while keeping independent pairing credentials', async () => {
  const { sqlite, env } = fixture();
  const host = await mintMachineEnrollment(env, 'acct-a', { name: 'workstation' });
  const hostPair = await redeemMachineEnrollment(env, { code: host.code, hostname: 'example-workstation' });
  const options = { instanceId: host.instanceId, runtimeName: 'docker-build', substrate: 'container' };
  const docker = await mintMachineEnrollment(env, 'acct-a', options);
  const dockerPair = await redeemMachineEnrollment(env, { code: docker.code, hostname: 'container', capabilities: { exec: true } });
  assert.notEqual(host.connectionId, docker.connectionId);
  assert.notEqual(hostPair.runtimeToken, dockerPair.runtimeToken);
  const [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.instanceId, host.instanceId);
  assert.equal(machine.connections.length, 2);
  const container = machine.connections.find(row => row.connectionId === docker.connectionId);
  assert.equal(container.runtimeName, 'docker-build');
  assert.equal(container.substrate, 'container');
  assert.deepEqual(container.capabilities, { exec: true });
  assert.equal(machine.hostname, 'example-workstation');
  await assert.rejects(mintMachineEnrollment(env, 'acct-a', options), { code: 'machine_runtime_already_paired' });
  await revokeMachineCredentials(env, 'acct-a', docker.connectionId);
  assert.equal(await authenticateMachine(env, dockerPair.credential), null);
  assert.equal((await authenticateMachine(env, hostPair.credential)).connectionId, host.connectionId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_instances').get().n, 1);
});

test('a heartbeat never proves health; only a fresh probe does', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'http://127.0.0.1:18765' });
  const report = publicUrl => reportMachine(env, paired.credential, { tunnel: { provider: 'url', publicUrl } });
  await report('https://one.example.com');
  await reportMachine(env, paired.credential, {});
  await report('https://one.example.com');
  // Heartbeat + endpoint registration is liveness, not execution health.
  assert.equal((await listMachines(env,'acct-a'))[0].health,'unknown');
  // A probe-written healthy value is honored while fresh, unknown when stale.
  const now = Math.floor(Date.now() / 1000);
  sqlite.prepare("UPDATE terminal_connections SET health_status='healthy',health_checked_at=? WHERE id=?").run(now, minted.connectionId);
  assert.equal((await listMachines(env,'acct-a'))[0].health,'healthy');
  sqlite.prepare("UPDATE terminal_connections SET health_checked_at=? WHERE id=?").run(now - 3600, minted.connectionId);
  assert.equal((await listMachines(env,'acct-a'))[0].health,'unknown');
  await report('https://two.example.com');
  assert.equal((await listMachines(env,'acct-a'))[0].health,'unknown');
});

test('remote session UUID registers against the credential account and closes once', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'http://127.0.0.1:18765' });
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const online = await reportMachine(env, paired.credential, { session: { id, state: 'online', client: 'agentsam-rc', version: '0.1.3', device_name: 'Sams-iMac.local' } });
  assert.deepEqual([online.session.id, online.session.state, online.session.connectionId], [id, 'online', minted.connectionId]);
  const row = sqlite.prepare('SELECT account_id,instance_id,state FROM agentsam_remote_sessions WHERE id=?').get(id);
  assert.deepEqual([row.account_id, row.instance_id, row.state], ['acct-a', minted.instanceId, 'online']);
  const offline = await reportMachine(env, paired.credential, { session: { id, state: 'offline', reason: 'sigint' } });
  assert.equal(offline.session.state, 'offline');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_remote_sessions').get().n, 1);
  await assert.rejects(
    reportMachine(env, paired.credential, { session: { id: 'not-a-uuid', state: 'online' } }),
    { code: 'remote_session_id_invalid' });
});

test('a superseded connection cannot keep its machine looking alive, and degraded health is visible', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'https://mac.example.com' });
  sqlite.prepare("UPDATE terminal_instances SET status='ready',last_seen_at=100 WHERE id=?").run(minted.instanceId);
  sqlite.prepare(`UPDATE terminal_connections SET is_active=0,provider_metadata_json=json_set(provider_metadata_json,'$.superseded_by','conn_replacement') WHERE id=?`).run(minted.connectionId);
  await assert.rejects(reportMachine(env, paired.credential, {}), { code: 'machine_connection_superseded' });
  assert.equal(sqlite.prepare('SELECT last_seen_at AS seen FROM terminal_instances WHERE id=?').get(minted.instanceId).seen, 100);

  sqlite.prepare(`UPDATE terminal_connections SET is_active=1,health_status='degraded',health_error='runtime_token_rejected' WHERE id=?`).run(minted.connectionId);
  const [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.health, 'degraded');
  assert.equal(machine.healthError, 'runtime_token_rejected');
  assert.equal(machine.connections[0].healthError, 'runtime_token_rejected');
});

test('pairing and rotation codes have no built-in expiry but stay single-use and are superseded on re-issue', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'No expiry' });
  assert.equal(minted.expiresAt, null);
  assert.equal(sqlite.prepare('SELECT expires_at FROM terminal_enrollment_tokens').get().expires_at, null);
  // Still redeemable long after the old 10 minute window, exactly once.
  const realNow = Date.now;
  Date.now = () => realNow() + 30 * 24 * 3600 * 1000;
  try {
    await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'http://127.0.0.1:7421' });
    await assert.rejects(redeemMachineEnrollment(env, { code: minted.code }), { code: 'machine_code_invalid_or_used' });
  } finally { Date.now = realNow; }

  const first = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  assert.equal(first.expiresAt, null);
  const second = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  assert.equal(second.expiresAt, null);
  await assert.rejects(redeemMachineEnrollment(env, { code: first.code }), { code: 'machine_code_invalid_or_used' });
});
