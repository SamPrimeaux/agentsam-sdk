import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { resolveAccountCredentialById } from '../../../../packages/agentsam-vault/src/runtime/account-resolver.js';
import {
  mintMachineEnrollment, redeemMachineEnrollment, authenticateMachine, listMachines,
  updateMachine, rotateMachineCredential, revokeMachineCredentials, removeMachine, setMachineTunnel, reportMachine,
  mergeMachines, deriveMachineConnectionStatus, machineIdentityKey, normalizeMachineIdentity,
} from './machine-pairing.js';

const migration = readFileSync(new URL('../migrations/1405_local_studio_terminal_schema_alignment.sql', import.meta.url), 'utf8');

const noExpiryMigration = readFileSync(new URL('../migrations/1487_terminal_enrollment_tokens_no_expiry.sql', import.meta.url), 'utf8');

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE tenants(id TEXT PRIMARY KEY); CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT); CREATE TABLE cloud_provider_connections (id TEXT PRIMARY KEY, owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed')));");
  sqlite.exec(migration);
  sqlite.exec(noExpiryMigration);
  // Live prod schema (migrations/d1/0040): credential scopes + provenance.
  sqlite.exec("ALTER TABLE terminal_connection_credentials ADD COLUMN scopes_json TEXT; ALTER TABLE terminal_connection_credentials ADD COLUMN issued_by_device_key_id TEXT;");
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
    daemon: { implementation: 'agentsamd', language: 'go' },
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
  // Enrollment records which daemon implementation actually paired, and
  // listMachines surfaces it instead of assuming the Go binary.
  assert.equal(machine.connections[0].daemon.id, 'agentsamd-go');
  assert.equal(machine.connections[0].daemon.language, 'go');
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code }), { code: 'machine_code_invalid_or_used' });
  assert.deepEqual(await authenticateMachine(env, paired.credential), { accountId: 'acct-a', connectionId: minted.connectionId, restricted: false, scopes: ['terminal.execute', 'terminal.read', 'terminal.machine.tunnel'] });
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
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code }), { code: 'machine_code_expired' });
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
  assert.deepEqual(await authenticateMachine(env, paired.credential), { accountId: 'acct-a', connectionId: a.connectionId, restricted: false, scopes: ['terminal.execute', 'terminal.read', 'terminal.machine.tunnel'] });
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

  await assert.rejects(mintMachineEnrollment(env, 'acct-a', { instanceId, name: 'Example Workstation' }), { code: 'machine_runtime_already_paired' });
  const second = await rotateMachineCredential(env, 'acct-a', enrollment.connectionId);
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

test('legacy offline session report clears the tunnel on terminal_connections, storing no session row', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'http://127.0.0.1:18765' });
  await reportMachine(env, paired.credential, { tunnel: { provider: 'url', publicUrl: 'https://mac.example.com' } });
  const offline = await reportMachine(env, paired.credential, { session: { id: 'legacy-uuid', state: 'offline', reason: 'sigint' } });
  assert.equal(offline.offline, true);
  assert.equal(offline.session, undefined);
  const conn = sqlite.prepare('SELECT endpoint_url,is_active FROM terminal_connections WHERE id=?').get(minted.connectionId);
  assert.equal(conn.endpoint_url, null);
  assert.equal(conn.is_active, 0);
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='agentsam_remote_sessions'").all();
  assert.equal(tables.length, 0);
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

test('pairing and rotation codes expire in 900 seconds by default, stay single-use, and are superseded on re-issue', async () => {
  const { sqlite, env } = fixture();
  const before = Math.floor(Date.now() / 1000);
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Bounded' });
  assert.ok(minted.expiresAt >= before + 900 && minted.expiresAt <= before + 905);
  assert.equal(sqlite.prepare('SELECT expires_at FROM terminal_enrollment_tokens').get().expires_at, minted.expiresAt);
  await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'http://127.0.0.1:7421' });
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code }), { code: 'machine_code_invalid_or_used' });

  const first = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  assert.ok(first.expiresAt > Math.floor(Date.now() / 1000));
  const second = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  assert.ok(second.expiresAt > Math.floor(Date.now() / 1000));
  await assert.rejects(redeemMachineEnrollment(env, { code: first.code }), { code: 'machine_code_invalid_or_used' });
});

test('revoked connection cannot be resurrected by a previously issued enrollment code', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code });
  // Owner issues a rotation code, then revokes before it is redeemed.
  const rotation = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  await revokeMachineCredentials(env, 'acct-a', minted.connectionId);
  await assert.rejects(redeemMachineEnrollment(env, { code: rotation.code }),
    (error) => ['machine_code_revoked', 'machine_code_invalid_or_used'].includes(error.code));
  assert.equal(await authenticateMachine(env, paired.credential), null);
  assert.equal(sqlite.prepare(
    'SELECT COUNT(*) AS n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 0);
  assert.equal(sqlite.prepare(
    'SELECT COUNT(*) AS n FROM terminal_enrollment_tokens WHERE consumed_at IS NULL').get().n, 0);
});

test('legacy NULL-expiry codes are treated as expired and must be re-issued', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Legacy' });
  sqlite.prepare('UPDATE terminal_enrollment_tokens SET expires_at=NULL').run();
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code }), { code: 'machine_code_expired' });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_connection_credentials').get().n, 0);
});

test('concurrent double redemption: exactly one wins', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Race' });
  const results = await Promise.allSettled([
    redeemMachineEnrollment(env, { code: minted.code }),
    redeemMachineEnrollment(env, { code: minted.code }),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected').length, 1);
  assert.equal(sqlite.prepare(
    'SELECT COUNT(*) AS n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 1);
});

test('redeem against a revoked connection state is rejected and mints nothing', async () => {
  const { sqlite, env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Revoked state' });
  // Simulate revoke landing after code issuance without consuming the code
  // (the race window): the claim guard must still refuse.
  sqlite.prepare("UPDATE terminal_connections SET health_error='machine_credentials_revoked' WHERE id=?")
    .run(minted.connectionId);
  await assert.rejects(redeemMachineEnrollment(env, { code: minted.code }), { code: 'machine_code_revoked' });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_connection_credentials').get().n, 0);
});

test('minting a fresh code supersedes outstanding codes for the same connection', async () => {
  const { env } = fixture();
  const first = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const second = await mintMachineEnrollment(env, 'acct-a', { instanceId: first.instanceId, name: 'Mac' });
  assert.equal(second.connectionId, first.connectionId);
  await assert.rejects(redeemMachineEnrollment(env, { code: first.code }), { code: 'machine_code_invalid_or_used' });
  const paired = await redeemMachineEnrollment(env, { code: second.code });
  assert.ok(await authenticateMachine(env, paired.credential));
});

test('redeem normalizes identity for unnamed and named runtimes and writes hw_model', async () => {
  const { sqlite, env } = fixture();
  const host = await mintMachineEnrollment(env, 'acct-a', { name: 'Sam iMac' });
  const paired = await redeemMachineEnrollment(env, {
    code: host.code, hostname: 'Sams-iMac.local', platform: 'darwin', arch: 'x64', hwModel: 'iMac18,3',
  });
  assert.deepEqual(paired.possibleDuplicateInstanceIds, []);
  let row = sqlite.prepare('SELECT hostname,platform,arch,hw_model,metadata_json FROM terminal_instances WHERE id=?').get(host.instanceId);
  assert.deepEqual([row.hostname, row.platform, row.arch, row.hw_model], ['Sams-iMac', 'macos', 'x86_64', 'iMac18,3']);
  assert.equal(JSON.parse(row.metadata_json).identity.key, 'sams-imac|macos|x86_64|imac18,3');
  assert.equal(JSON.parse(row.metadata_json).identity.unique, false);

  // A named container runtime reports its own identity on its connection and
  // must not overwrite the host record.
  const docker = await mintMachineEnrollment(env, 'acct-a', { instanceId: host.instanceId, runtimeName: 'docker-build', substrate: 'container' });
  await redeemMachineEnrollment(env, { code: docker.code, hostname: 'container-1', platform: 'linux', arch: 'arm64', capabilities: { exec: true } });
  row = sqlite.prepare('SELECT hostname,platform FROM terminal_instances WHERE id=?').get(host.instanceId);
  assert.deepEqual([row.hostname, row.platform], ['Sams-iMac', 'macos']);
  const connMeta = JSON.parse(sqlite.prepare('SELECT provider_metadata_json FROM terminal_connections WHERE id=?').get(docker.connectionId).provider_metadata_json);
  assert.equal(connMeta.identity.hostname, 'container-1');

  // Named runtime on a host record with no identity yet fills the gaps.
  const bare = await mintMachineEnrollment(env, 'acct-a', { name: 'Bare' });
  const named = await mintMachineEnrollment(env, 'acct-a', { instanceId: bare.instanceId, runtimeName: 'agent', substrate: 'host' });
  await redeemMachineEnrollment(env, { code: named.code, hostname: 'Bare-Mac.local', platform: 'darwin', arch: 'arm64', model: 'Mac14,2' });
  row = sqlite.prepare('SELECT hostname,platform,arch,hw_model FROM terminal_instances WHERE id=?').get(bare.instanceId);
  assert.deepEqual([row.hostname, row.platform, row.arch, row.hw_model], ['Bare-Mac', 'macos', 'arm64', 'Mac14,2']);
});

test('legacy darwin/.local rows normalize on read and surface as duplicate candidates, never auto-merged', async () => {
  const { sqlite, env } = fixture();
  const insert = (instanceId, connectionId, hostname, platform) => {
    sqlite.prepare(`INSERT INTO terminal_instances(id,account_id,name,provider,substrate,provider_product,status,hostname,platform,arch,metadata_json)
      VALUES (?,'acct-a','Sam iMac','agentsam','host','agentsamd','ready',?,?,'arm64','{}')`).run(instanceId, hostname, platform);
    sqlite.prepare(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,auth_mode,is_default,is_active,priority,provider_metadata_json)
      VALUES (?,'acct-a',?,'Sam iMac','agentsamd','pairing','connection_token',0,0,50,'{"execution_lane":"local"}')`).run(connectionId, instanceId);
  };
  insert('tinst_legacy_a', 'conn_legacy_a', 'Sams-iMac.local', 'darwin');
  insert('tinst_legacy_b', 'conn_legacy_b', 'Sams-iMac', 'macos');
  const machines = await listMachines(env, 'acct-a');
  assert.equal(machines.length, 2, 'candidates are suggested, not merged');
  for (const machine of machines) {
    assert.equal(machine.platform, 'macos');
    assert.equal(machine.hostname, 'Sams-iMac');
    assert.equal(machine.possibleDuplicateInstanceIds.length, 1);
  }
  assert.equal(machineIdentityKey({ hostname: 'Sams-iMac.local', platform: 'darwin', arch: 'arm64' }),
    machineIdentityKey({ hostname: 'sams-imac', platform: 'macos', arch: 'aarch64' }));
  assert.deepEqual(normalizeMachineIdentity({ platform: 'freebsd', arch: 'sparc' }),
    { hostname: null, platform: null, arch: null, hwModel: null });
});

test('status vocabulary separates enrollment, reachability, verification and heartbeat', () => {
  const now = 100000;
  const base = { runtimeAdapter: 'agentsamd', transport: 'direct_https', endpointUrl: 'https://mac.example.com',
    isActive: true, health: 'unknown', healthCheckedAt: null, healthError: null, activeCredentials: 1, expiredCredentials: 0 };
  const status = (patch, opts = {}) => deriveMachineConnectionStatus({ ...base, ...patch }, { now, ...opts }).code;
  assert.equal(status({ activeCredentials: 0 }, { instanceStatus: 'provisioning' }), 'waiting_for_pairing');
  assert.equal(status({ activeCredentials: 0 }), 'not_paired');
  assert.equal(status({ activeCredentials: 0, expiredCredentials: 1 }), 'credential_expired');
  assert.equal(status({ healthError: 'machine_credentials_revoked', activeCredentials: 0 }), 'revoked');
  assert.equal(status({ endpointUrl: null, isActive: false, health: 'unreachable' }), 'paired_local_only');
  assert.equal(status({ isActive: false }), 'disabled');
  assert.equal(status({ health: 'healthy', healthCheckedAt: now - 300 }), 'verified_online');
  assert.equal(status({ health: 'healthy', healthCheckedAt: now - 301 }), 'paired_not_verified');
  assert.equal(status({ health: 'unreachable', healthCheckedAt: now - 10 }), 'probe_failed');
  assert.equal(status({ transport: 'cloudflare_relay' }), 'transport_retired');
  // A fresh heartbeat is liveness only; it never upgrades verification.
  const heartbeatOnly = deriveMachineConnectionStatus(base, { now, lastSeenAt: now - 5 });
  assert.equal(heartbeatOnly.code, 'paired_not_verified');
  assert.equal(heartbeatOnly.heartbeat.fresh, true);
  assert.equal(heartbeatOnly.verification, 'not_verified');
});

test('device rollup is the best connection and credential counts are expiry-aware', async () => {
  const { sqlite, env } = fixture();
  const host = await mintMachineEnrollment(env, 'acct-a', { name: 'Sam iMac' });
  const paired = await redeemMachineEnrollment(env, { code: host.code, hostname: 'Sams-iMac.local', platform: 'darwin', arch: 'arm64' });
  await setMachineTunnel(env, 'acct-a', host.connectionId, { provider: 'cloudflared', publicUrl: 'https://mac.example.com' });
  const now = Math.floor(Date.now() / 1000);
  sqlite.prepare("UPDATE terminal_connections SET health_status='healthy',health_checked_at=? WHERE id=?").run(now, host.connectionId);
  // Second, stale-primary-shaped connection: default + priority would sort it
  // first, but its probe failed; the healthy connection must win the rollup.
  sqlite.prepare("UPDATE terminal_connections SET is_default=0 WHERE id=?").run(host.connectionId);
  sqlite.prepare(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,endpoint_url,auth_mode,is_default,is_active,priority,health_status,health_checked_at,provider_metadata_json)
    VALUES ('conn_stale','acct-a',?,'Stale','agentsamd','direct_https','https://stale.example.com','connection_token',1,1,1,'unreachable',?,'{"execution_lane":"local"}')`).run(host.instanceId, now);
  // Expired credential must not count as active.
  sqlite.prepare(`INSERT INTO terminal_connection_credentials(account_id,connection_id,credential_hash,prefix,expires_at_unix)
    VALUES ('acct-a',?,'expired-hash','agsc_exp',?)`).run(host.connectionId, now - 10);
  const [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.deviceStatus.code, 'verified_online');
  assert.equal(machine.bestConnectionId, host.connectionId);
  const healthy = machine.connections.find(c => c.connectionId === host.connectionId);
  assert.equal(healthy.activeCredentials, 1);
  assert.equal(healthy.expiredCredentials, 1);
  assert.ok(await authenticateMachine(env, paired.credential));
});

test('device rollup exposes a failed active route instead of hiding it behind pairing-only enrollment', async () => {
  const { sqlite, env } = fixture();
  const host = await mintMachineEnrollment(env, 'acct-a', { name: 'VM' });
  await redeemMachineEnrollment(env, { code: host.code, hostname: 'vm', platform: 'linux', arch: 'x86_64' });
  const now = Math.floor(Date.now() / 1000);
  // The original enrollment is paired but cannot be reached remotely.
  sqlite.prepare(`UPDATE terminal_connections SET transport='pairing', endpoint_url=NULL, is_active=0 WHERE id=?`).run(host.connectionId);
  sqlite.prepare(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,endpoint_url,auth_mode,is_default,is_active,priority,health_status,health_checked_at,provider_metadata_json)
    VALUES ('conn_active_failed','acct-a',?,'Remote','execos_legacy','direct_https','https://vm.example.com','platform_bridge',0,1,90,'degraded',?,'{"execution_lane":"remote"}')`).run(host.instanceId, now);
  const [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.connections.length, 2);
  assert.equal(machine.connections.find(c => c.connectionId === host.connectionId).connectionStatus.code, 'paired_local_only');
  assert.equal(machine.bestConnectionId, 'conn_active_failed');
  assert.equal(machine.deviceStatus.code, 'probe_failed');
  // A paired-local machine remains valid when there is no active remote route.
  sqlite.prepare(`UPDATE terminal_connections SET is_active=0 WHERE id='conn_active_failed'`).run();
  const [localOnly] = await listMachines(env, 'acct-a');
  assert.equal(localOnly.bestConnectionId, host.connectionId);
  assert.equal(localOnly.deviceStatus.code, 'paired_local_only');
});

test('owner-confirmed merge repoints connections, sessions, tokens and instance-bound credentials; pairing survives', async () => {
  const { sqlite, env } = fixture();
  sqlite.exec(readFileSync(new URL('../migrations/1462_terminal_execution_tables_backfill.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/1450_agentsam_api_credential_identity.sql', import.meta.url), 'utf8'));
  // Survivor: the record Sam keeps. Duplicate: legacy darwin/.local record
  // holding the live pairing, a session, a job, a forward and a subject key.
  const survivor = await mintMachineEnrollment(env, 'acct-a', { name: 'Sam iMac' });
  await redeemMachineEnrollment(env, { code: survivor.code, hostname: 'Sams-iMac', platform: 'macos', arch: 'arm64' });
  const duplicate = await mintMachineEnrollment(env, 'acct-a', { name: 'Sams-iMac.local' });
  const dupPair = await redeemMachineEnrollment(env, { code: duplicate.code, hostname: 'Sams-iMac.local', platform: 'darwin', arch: 'arm64', hwModel: 'iMac18,3' });
  assert.deepEqual(dupPair.possibleDuplicateInstanceIds, [survivor.instanceId]);
  sqlite.prepare(`INSERT INTO terminal_sessions(id,account_id,instance_id,connection_id,pty_slot,status,shell,auth_token_hash,expires_at)
    VALUES ('term_1','acct-a',?,?,'primary','active','/bin/zsh','hash',9999999999)`).run(duplicate.instanceId, duplicate.connectionId);
  sqlite.prepare(`INSERT INTO terminal_jobs(id,account_id,instance_id,connection_id,status) VALUES ('tjob_1','acct-a',?,?,'completed')`)
    .run(duplicate.instanceId, duplicate.connectionId);
  sqlite.prepare(`INSERT INTO terminal_port_forwards(id,account_id,instance_id,connection_id,local_port,status)
    VALUES ('fwd_1','acct-a',?, ?,3000,'active')`).run(duplicate.instanceId, duplicate.connectionId);
  sqlite.prepare(`INSERT INTO agentsam_api_credentials(id,account_id,credential_hash,prefix,label,subject_type,subject_id,scopes_json)
    VALUES ('cred_1','acct-a','hash-1','brk_','device','instance',?,'["terminal.read"]')`).run(duplicate.instanceId);
  sqlite.prepare(`INSERT INTO terminal_instances(id,account_id,name,provider,substrate,status,metadata_json)
    VALUES ('tinst_container','acct-a','box','agentsam','container','ready',?)`)
    .run(JSON.stringify({ host_instance_id: duplicate.instanceId }));

  await assert.rejects(mergeMachines(env, 'acct-a', { survivorInstanceId: survivor.instanceId, duplicateInstanceId: survivor.instanceId }),
    { code: 'machine_merge_same_instance' });
  await assert.rejects(mergeMachines(env, 'acct-b', { survivorInstanceId: survivor.instanceId, duplicateInstanceId: duplicate.instanceId }),
    { code: 'machine_not_found' });
  await assert.rejects(mergeMachines(env, 'acct-a', { survivorInstanceId: survivor.instanceId, duplicateInstanceId: 'tinst_container' }),
    { code: 'machine_merge_substrate_mismatch' });

  const merged = await mergeMachines(env, 'acct-a', { survivorInstanceId: survivor.instanceId, duplicateInstanceId: duplicate.instanceId });
  assert.deepEqual(merged.movedConnectionIds, [duplicate.connectionId]);
  const alias = sqlite.prepare('SELECT status,metadata_json FROM terminal_instances WHERE id=?').get(duplicate.instanceId);
  assert.ok(alias, 'duplicate record is preserved as an aligned alias, never deleted');
  assert.equal(alias.status, 'stopped');
  assert.equal(JSON.parse(alias.metadata_json).merged_into, survivor.instanceId);
  assert.equal(JSON.parse(alias.metadata_json).superseded, true);
  await assert.rejects(mergeMachines(env, 'acct-a', { survivorInstanceId: survivor.instanceId, duplicateInstanceId: duplicate.instanceId }),
    { code: 'machine_already_merged' });
  for (const table of ['terminal_connections', 'terminal_sessions', 'terminal_jobs', 'terminal_port_forwards', 'terminal_enrollment_tokens']) {
    const rows = sqlite.prepare(`SELECT instance_id FROM ${table} WHERE account_id='acct-a'`).all();
    assert.ok(rows.every(row => row.instance_id === survivor.instanceId), `${table} repointed`);
  }
  assert.equal(sqlite.prepare("SELECT subject_id FROM agentsam_api_credentials WHERE id='cred_1'").get().subject_id, survivor.instanceId);
  assert.equal(JSON.parse(sqlite.prepare("SELECT metadata_json FROM terminal_instances WHERE id='tinst_container'").get().metadata_json).host_instance_id, survivor.instanceId);
  const survivorRow = sqlite.prepare('SELECT hw_model,metadata_json FROM terminal_instances WHERE id=?').get(survivor.instanceId);
  assert.equal(survivorRow.hw_model, 'iMac18,3', 'identity gaps fill from the duplicate');
  assert.deepEqual(JSON.parse(survivorRow.metadata_json).merged_instance_ids, [duplicate.instanceId]);
  // The daemon paired under the duplicate still authenticates, and its next
  // report carries the survivor instance id for local self-heal.
  assert.equal((await authenticateMachine(env, dupPair.credential)).connectionId, duplicate.connectionId);
  const report = await reportMachine(env, dupPair.credential, { verify: true });
  assert.equal(report.instanceId, survivor.instanceId);
  const machines = await listMachines(env, 'acct-a');
  assert.equal(machines.filter(m => m.substrate === 'host').length, 1);
  assert.equal(machines[0].connections.length, 2);
});


test('bounded account-owned enrollment binds the exact device, account and connection; receipt identifies this code only', async () => {
  const { env, sqlite } = fixture();
  const a = await mintMachineEnrollment(env, 'acct-a', { name: 'Same Mac', expiresInSeconds: 900 });
  const b = await mintMachineEnrollment(env, 'acct-b', { name: 'Same Mac', expiresInSeconds: 900 });
  assert.equal(a.accountId, 'acct-a');
  assert.notEqual(a.instanceId, b.instanceId);
  assert.notEqual(a.connectionId, b.connectionId);
  assert.notEqual(a.enrollmentId, b.enrollmentId);
  const now = Math.floor(Date.now() / 1000);
  assert.ok(a.expiresAt >= now + 899 && a.expiresAt <= now + 900);
  assert.equal((await listMachines(env, 'acct-a'))[0].activeEnrollmentId, null);
  for (const wrong of [{ accountId: b.accountId }, { instanceId: b.instanceId }, { connectionId: b.connectionId }]) {
    await assert.rejects(redeemMachineEnrollment(env, { code: a.code, accountId: a.accountId,
      instanceId: a.instanceId, connectionId: a.connectionId, ...wrong }), { code: 'machine_code_invalid_or_used' });
  }
  assert.equal(sqlite.prepare('SELECT consumed_at FROM terminal_enrollment_tokens WHERE id=?').get(a.enrollmentId).consumed_at, null);
  const paired = await redeemMachineEnrollment(env, { code: a.code, accountId: a.accountId,
    instanceId: a.instanceId, connectionId: a.connectionId, hostname: 'same-mac.local', platform: 'macos' });
  assert.deepEqual([paired.accountId, paired.instanceId, paired.connectionId, paired.enrollmentId],
    [a.accountId, a.instanceId, a.connectionId, a.enrollmentId]);
  assert.deepEqual(await reportMachine(env, paired.credential, { verify: true }),
    { accountId: a.accountId, connectionId: a.connectionId, instanceId: a.instanceId, verified: true });
  const [first] = await listMachines(env, 'acct-a');
  assert.equal(first.activeEnrollmentId, a.enrollmentId);
  assert.equal(first.connections[0].activeEnrollmentId, a.enrollmentId);
  const originalCredential = sqlite.prepare('SELECT id,rotated_from_id FROM terminal_connection_credentials WHERE account_id=? AND connection_id=?')
    .get(a.accountId, a.connectionId);
  assert.equal(originalCredential.rotated_from_id, null);
  const [other] = await listMachines(env, 'acct-b');
  assert.equal(other.instanceId, b.instanceId);
  assert.equal(other.activeEnrollmentId, null);
  const rotated = await rotateMachineCredential(env, 'acct-a', a.connectionId, { expiresInSeconds: 900 });
  assert.equal((await listMachines(env, 'acct-a'))[0].activeEnrollmentId, a.enrollmentId, 'old credential remains active until new code redeems');
  await redeemMachineEnrollment(env, { code: rotated.code, accountId: a.accountId, instanceId: a.instanceId, connectionId: a.connectionId });
  assert.equal((await listMachines(env, 'acct-a'))[0].activeEnrollmentId, rotated.enrollmentId);
  const newCredential = sqlite.prepare('SELECT id,rotated_from_id FROM terminal_connection_credentials WHERE account_id=? AND connection_id=? AND revoked_at_unix IS NULL')
    .get(a.accountId, a.connectionId);
  assert.equal(newCredential.rotated_from_id, originalCredential.id);
  assert.equal(await authenticateMachine(env, paired.credential), null);
  assert.deepEqual((await listMachines(env, 'acct-b')).map(row => row.instanceId), [b.instanceId]);
});

test('reissuing an unpaired enrollment invalidates only its previous code; revoked runtime requires explicit rotation', async () => {
  const { env, sqlite } = fixture();
  const first = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac', expiresInSeconds: 900 });
  const second = await mintMachineEnrollment(env, 'acct-a', { instanceId: first.instanceId, expiresInSeconds: 900 });
  assert.equal(first.connectionId, second.connectionId);
  assert.notEqual(first.enrollmentId, second.enrollmentId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_connections').get().n, 1);
  await assert.rejects(redeemMachineEnrollment(env, { code: first.code }), { code: 'machine_code_invalid_or_used' });
  const paired = await redeemMachineEnrollment(env, { code: second.code });
  const unused = await rotateMachineCredential(env, 'acct-a', second.connectionId, { expiresInSeconds: 900 });
  await revokeMachineCredentials(env, 'acct-a', second.connectionId);
  await assert.rejects(redeemMachineEnrollment(env, { code: unused.code }), { code: 'machine_code_invalid_or_used' });
  assert.equal(await authenticateMachine(env, paired.credential), null);
  assert.equal((await listMachines(env, 'acct-a'))[0].activeEnrollmentId, null);
  await assert.rejects(mintMachineEnrollment(env, 'acct-a', { instanceId: first.instanceId }), { code: 'machine_runtime_already_paired' });
  await assert.rejects(rotateMachineCredential(env, 'acct-a', first.connectionId, { refuseRevoked: true }), { code: 'machine_connection_revoked' });
  const prior = sqlite.prepare('SELECT id FROM terminal_connection_credentials WHERE account_id=? AND connection_id=?').get('acct-a', first.connectionId);
  const approved = await rotateMachineCredential(env, 'acct-a', first.connectionId, { expiresInSeconds: 900 });
  assert.ok(await redeemMachineEnrollment(env, { code: approved.code }));
  assert.equal(sqlite.prepare('SELECT rotated_from_id FROM terminal_connection_credentials WHERE account_id=? AND connection_id=? AND revoked_at_unix IS NULL')
    .get('acct-a', first.connectionId).rotated_from_id, prior.id);
  const neverPaired = await mintMachineEnrollment(env, 'acct-a', { expiresInSeconds: 900 });
  await revokeMachineCredentials(env, 'acct-a', neverPaired.connectionId);
  await assert.rejects(redeemMachineEnrollment(env, { code: neverPaired.code }), { code: 'machine_code_invalid_or_used' });
  await assert.rejects(mintMachineEnrollment(env, 'acct-a', { instanceId: neverPaired.instanceId }), { code: 'machine_runtime_already_paired' });
});

test('a revoke during a provisional code claim blocks the credential swap and cannot resurrect access', async () => {
  const { env, sqlite } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { expiresInSeconds: 900 });
  const paired = await redeemMachineEnrollment(env, { code: minted.code });
  const replacement = await rotateMachineCredential(env, 'acct-a', minted.connectionId, { expiresInSeconds: 900 });
  const originalBatch = env.DB.batch;
  let interrupted = false;
  env.DB.batch = async statements => {
    // A guarded credential swap has seven or more statements: intercept the
    // actual commit boundary after Vault has provisioned the candidate token.
    if (!interrupted && statements.length >= 7) {
      interrupted = true;
      assert.equal(sqlite.prepare("SELECT json_extract(metadata_json,'$.enrollment_state') AS state FROM terminal_enrollment_tokens WHERE id=?").get(replacement.enrollmentId).state, 'claimed');
      await revokeMachineCredentials(env, 'acct-a', minted.connectionId);
    }
    return originalBatch(statements);
  };
  await assert.rejects(redeemMachineEnrollment(env, { code: replacement.code }), { code: 'machine_code_invalid_or_used' });
  assert.equal(interrupted, true);
  assert.equal(await authenticateMachine(env, paired.credential), null);
  assert.equal((await listMachines(env, 'acct-a'))[0].activeEnrollmentId, null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM user_secrets WHERE is_active=1').get().n, 0);
  await assert.rejects(redeemMachineEnrollment(env, { code: replacement.code }), { code: 'machine_code_invalid_or_used' });
});


test('superseding a provisional rotation preserves the already-active credential and only the new code can replace it', async () => {
  const { env, sqlite } = fixture();
  const original = await mintMachineEnrollment(env, 'acct-a', { expiresInSeconds: 900 });
  const paired = await redeemMachineEnrollment(env, { code: original.code });
  const first = await rotateMachineCredential(env, 'acct-a', original.connectionId, { expiresInSeconds: 900 });
  const originalBatch = env.DB.batch;
  let newer = null;
  env.DB.batch = async statements => {
    if (!newer && statements.length >= 7) {
      newer = await rotateMachineCredential(env, 'acct-a', original.connectionId, { expiresInSeconds: 900 });
    }
    return originalBatch(statements);
  };
  await assert.rejects(redeemMachineEnrollment(env, { code: first.code }), { code: 'machine_code_invalid_or_used' });
  assert.ok(newer);
  assert.ok(await authenticateMachine(env, paired.credential));
  assert.equal((await listMachines(env, 'acct-a'))[0].activeEnrollmentId, original.enrollmentId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM user_secrets WHERE is_active=1').get().n, 1);
  await redeemMachineEnrollment(env, { code: newer.code, accountId: original.accountId, instanceId: original.instanceId, connectionId: original.connectionId });
  assert.equal((await listMachines(env, 'acct-a'))[0].activeEnrollmentId, newer.enrollmentId);
  assert.equal(await authenticateMachine(env, paired.credential), null);
});

test('a temporary quick tunnel never replaces a permanent machine address', async () => {
  const { env } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'https://mac.example.com' });
  const reply = await reportMachine(env, paired.credential, { tunnel: { provider: 'cloudflared', publicUrl: 'https://quiet-river.trycloudflare.com' } });
  assert.equal(reply.keptEndpoint, 'https://mac.example.com');
  await reportMachine(env, paired.credential, { tunnel: null });
  const [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.endpointUrl, 'https://mac.example.com');
  assert.equal(machine.isActive, true);
});

test('two computers on one account pair and report independently', async () => {
  const { env } = fixture();
  const pair = async (name, host) => {
    const minted = await mintMachineEnrollment(env, 'acct-a', { name });
    return redeemMachineEnrollment(env, { code: minted.code, endpointUrl: `https://${host}` });
  };
  const imac = await pair('iMac', 'imac.example.com');
  const laptop = await pair('Laptop', 'laptop.example.com');
  assert.notEqual(imac.connectionId, laptop.connectionId);
  assert.notEqual(imac.credential, laptop.credential);
  await reportMachine(env, laptop.credential, { tunnel: { provider: 'url', publicUrl: 'https://laptop-new.example.com' } });
  await reportMachine(env, imac.credential, {});
  const byName = Object.fromEntries((await listMachines(env, 'acct-a')).map((row) => [row.name, row.endpointUrl]));
  assert.equal(byName.iMac, 'https://imac.example.com');
  assert.equal(byName.Laptop, 'https://laptop-new.example.com');
});
