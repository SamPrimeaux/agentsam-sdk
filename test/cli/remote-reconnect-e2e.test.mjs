// End-to-end reconnection semantics: the real CLI setup lifecycle and the real
// Local Studio machine-pairing authority over an in-memory D1-compatible store.
// Reproduces "Preparing this computer… machine_runtime_already_paired" for an
// existing device whose credential is not on this computer, and proves the
// recovery keeps the device identity and leaves exactly one live credential.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { runSetupRuntime } from '../../src/commands/setup.js';
import { readMachineConfig, runtimeTokenPath, writeMachineConfig } from '../../src/remote-control/machine-connection.js';
import {
  mintMachineEnrollment, redeemMachineEnrollment, listMachines, rotateMachineCredential, revokeMachineCredentials, authenticateMachine, reportMachine,
} from '../../apps/local-studio/backend/worker/machine-pairing.js';
import { resolveAccountCredentialById } from '../../packages/agentsam-vault/src/runtime/account-resolver.js';

const migrations = new URL('../../apps/local-studio/backend/migrations/', import.meta.url);

function store() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE tenants(id TEXT PRIMARY KEY); CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT); CREATE TABLE cloud_provider_connections (id TEXT PRIMARY KEY, owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed')));");
  for (const file of ['1405_local_studio_terminal_schema_alignment.sql', '1487_terminal_enrollment_tokens_no_expiry.sql', '1457_agentsamd_vault_service.sql']) {
    sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  sqlite.exec("ALTER TABLE terminal_connection_credentials ADD COLUMN scopes_json TEXT; ALTER TABLE terminal_connection_credentials ADD COLUMN issued_by_device_key_id TEXT;");
  sqlite.exec("CREATE TABLE user_secrets (id TEXT PRIMARY KEY,account_id TEXT NOT NULL,secret_name TEXT NOT NULL,secret_value_encrypted TEXT NOT NULL,secret_type TEXT,kind TEXT,description TEXT,service_name TEXT REFERENCES agentsam_service_registry(service_name),is_active INTEGER,scopes_json TEXT,created_at INTEGER,updated_at INTEGER,metadata_json TEXT,expires_at INTEGER,UNIQUE(account_id,secret_name,service_name)); INSERT INTO accounts(id) VALUES ('acct-a')");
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
  const env = { DB, VAULT_MASTER_KEY: 'v1.' + Buffer.alloc(32, 9).toString('base64'), RUNTIME_FETCH: async () => new Response(null, { status: 204 }) };
  return { sqlite, env };
}

// The account-authenticated machine routes, as machine-pairing-routes.js maps them.
function hostedRoutes(env, accountId) {
  const calls = [];
  const studioRequestImpl = async (pathname, { method = 'GET', body } = {}) => {
    calls.push(`${method} ${pathname}`);
    const fail = (error, status, extra = {}) => Object.assign(new Error(error), { code: error, status, payload: { ok: false, error, ...extra } });
    try {
      if (pathname === '/api/machines' && method === 'GET') return { ok: true, machines: await listMachines(env, accountId) };
      if (pathname === '/api/machines' && method === 'POST') return { ok: true, ...await mintMachineEnrollment(env, accountId, body) };
      const rotate = pathname.match(/^\/api\/machines\/([^/]+)\/rotate$/);
      if (rotate && method === 'POST') return { ok: true, ...await rotateMachineCredential(env, accountId, decodeURIComponent(rotate[1]), { refuseRevoked: body?.recover === true }) };
      throw fail('method_not_allowed', 405);
    } catch (error) {
      if (error.payload) throw error;
      throw fail(error.code, error.code === 'machine_runtime_already_paired' ? 409 : 400,
        error.connectionId ? { connectionId: error.connectionId, instanceId: error.instanceId } : {});
    }
  };
  const fetchImpl = async (url, init) => {
    assert.match(String(url), /\/api\/machines\/pair$/);
    try {
      const result = await redeemMachineEnrollment(env, JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, ...result }), { status: 201 });
    } catch (error) {
      return new Response(JSON.stringify({ ok: false, error: error.code }), { status: 403 });
    }
  };
  return { calls, studioRequestImpl, fetchImpl };
}

// The real server-side verification, reached the way the client reaches it.
function verifier(env, { unreachable = false } = {}) {
  const calls = [];
  const impl = async (cfg) => {
    calls.push(cfg.credential.slice(0, 6));
    if (unreachable) return { state: 'unverified', reason: 'server_unreachable' };
    try { await reportMachine(env, cfg.credential, { verify: true }); return { state: 'valid' }; }
    catch (error) {
      if (error.code === 'machine_credential_invalid') return { state: 'rejected' };
      if (error.code === 'machine_connection_superseded') return { state: 'superseded' };
      return { state: 'unverified', reason: error.code };
    }
  };
  return { calls, impl };
}

function cliOptions(home, routes, output, verify = null) {
  // A running daemon that genuinely stops and starts.
  const daemon = { running: true };
  return {
    home, env: { AGENTSAM_HOME: path.join(home, '.agentsam') }, consumerRemote: true,
    write: (value) => output.push(value),
    planRuntimeSetupImpl: async () => ({ recommended: { eligible: true, profile: { id: 'native_host' }, target: 'host', goap: {} }, facts: { agentsamd: { installed: true } } }),
    writeRuntimePlanReceiptImpl: () => path.join(home, 'plan.json'),
    writeRuntimeInstallReceiptImpl: () => path.join(home, 'install.json'),
    probeAgentsamdImpl: async () => (daemon.running ? { ok: true, url: 'http://127.0.0.1:18765' } : { ok: false, error: 'connection_refused' }),
    runRuntimeImpl: async ([action]) => { daemon.running = action !== 'stop'; return 0; },
    studioRequestImpl: routes.studioRequestImpl,
    fetchImpl: routes.fetchImpl,
    ...(verify ? { verifyMachineCredentialImpl: verify.impl } : {}),
  };
}

async function pairedDevice(env) {
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Example Mac' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code, hostname: 'example-mac', platform: 'darwin', arch: 'arm64' });
  return { minted, paired };
}

test('reproduction: plain enrollment of an existing credentialed device fails with an actionable message, not a dead end', async () => {
  const { env } = store();
  const { minted } = await pairedDevice(env);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-reconnect-'));
  const output = [];
  await assert.rejects(
    runSetupRuntime(['--yes', '--host', 'https://studio.example.test', '--instance-id', minted.instanceId], cliOptions(home, hostedRoutes(env, 'acct-a'), output)),
    (error) => /machine_runtime_already_paired/.test(error.message)
      && error.message.includes(`--recover-connection ${minted.connectionId}`)
      && !/delete|remove/i.test(error.message),
  );
});

test('lost local state: recovery keeps instance and connection identity and leaves one live credential', async () => {
  const { sqlite, env } = store();
  const { minted, paired: oldPair } = await pairedDevice(env);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-reconnect-'));
  const routes = hostedRoutes(env, 'acct-a');
  const output = [];
  const code = await runSetupRuntime(['--yes', '--host', 'https://studio.example.test', '--instance-id', minted.instanceId, '--recover-connection', minted.connectionId], cliOptions(home, routes, output));
  assert.equal(code, 0, output.join(''));
  assert.equal(routes.calls.includes('POST /api/machines'), false, 'recovery never enrolls a new runtime');
  assert.ok(routes.calls.includes(`POST /api/machines/${minted.connectionId}/rotate`));

  const cfg = readMachineConfig(home, { AGENTSAM_HOME: path.join(home, '.agentsam') });
  assert.equal(cfg.instanceId, minted.instanceId);
  assert.equal(cfg.connectionId, minted.connectionId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_instances').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connections').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 1);
  assert.equal(await authenticateMachine(env, oldPair.credential), null, 'the lost credential is retired');
  assert.equal((await authenticateMachine(env, cfg.credential)).connectionId, minted.connectionId);

  // Hosted runtime authentication: the account Vault copy and the daemon's token file agree.
  const { credential_ref: ref } = sqlite.prepare('SELECT credential_ref FROM terminal_connections WHERE id=?').get(minted.connectionId);
  const vault = await resolveAccountCredentialById({ env, accountId: 'acct-a', credentialId: ref, purpose: 'terminal.runtime' });
  const local = fs.readFileSync(runtimeTokenPath(home, { AGENTSAM_HOME: path.join(home, '.agentsam') }), 'utf8').trim();
  assert.equal(vault.value, local);

  // Repeated startup is idempotent: reuse, no rotation, no new credential.
  const again = hostedRoutes(env, 'acct-a');
  assert.equal(await runSetupRuntime(['--yes', '--host', 'https://studio.example.test'], cliOptions(home, again, [])), 0);
  assert.equal(again.calls.some((c) => c.startsWith('POST')), false);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials').get().n, 2);
});

test('runtime token drift on a paired computer renews the credential for the same connection', async () => {
  const { sqlite, env } = store();
  const { minted } = await pairedDevice(env);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-reconnect-'));
  await runSetupRuntime(['--yes', '--host', 'https://studio.example.test', '--instance-id', minted.instanceId, '--recover-connection', minted.connectionId], cliOptions(home, hostedRoutes(env, 'acct-a'), []));
  sqlite.prepare("UPDATE terminal_connections SET health_status='degraded', health_error='runtime_token_rejected' WHERE id=?").run(minted.connectionId);
  const routes = hostedRoutes(env, 'acct-a');
  const output = [];
  assert.equal(await runSetupRuntime(['--yes', '--host', 'https://studio.example.test'], cliOptions(home, routes, output)), 0);
  assert.ok(routes.calls.includes(`POST /api/machines/${minted.connectionId}/rotate`));
  assert.match(output.join(''), /Runtime credential out of sync/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 1);
  assert.equal(readMachineConfig(home, { AGENTSAM_HOME: path.join(home, '.agentsam') }).connectionId, minted.connectionId);
});

test('concurrent recoveries for one device cannot both win or create duplicates', async () => {
  const { sqlite, env } = store();
  const { minted } = await pairedDevice(env);
  const first = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  const second = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  await assert.rejects(redeemMachineEnrollment(env, { code: first.code }), { code: 'machine_code_invalid_or_used' });
  await redeemMachineEnrollment(env, { code: second.code });
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connections').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 1);
});

test('a revoked device requires explicit replacement code and keeps the same connection', async () => {
  const { sqlite, env } = store();
  const { minted } = await pairedDevice(env);
  await revokeMachineCredentials(env, 'acct-a', minted.connectionId);
  const [machine] = await listMachines(env, 'acct-a');
  assert.equal(machine.connections[0].activeCredentials, 0, 'nothing for the client to recover');
  await assert.rejects(mintMachineEnrollment(env, 'acct-a', { instanceId: minted.instanceId }), /machine_runtime_already_paired/);
  const again = await rotateMachineCredential(env, 'acct-a', minted.connectionId, { expiresInSeconds: 900 });
  assert.equal(again.connectionId, minted.connectionId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connections').get().n, 1);
});

const HOST = ['--yes', '--host', 'https://studio.example.test'];
const stateEnv = (home) => ({ AGENTSAM_HOME: path.join(home, '.agentsam') });
async function recoveredDevice(env, sqlite) {
  const { minted } = await pairedDevice(env);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-reconnect-'));
  await runSetupRuntime([...HOST, '--instance-id', minted.instanceId, '--recover-connection', minted.connectionId], cliOptions(home, hostedRoutes(env, 'acct-a'), [], verifier(env)));
  return { minted, home };
}

test('a valid saved pairing is verified read-only and reused: no rotation, no new credential', async () => {
  const { sqlite, env } = store();
  const { home } = await recoveredDevice(env, sqlite);
  const before = sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials').get().n;
  const verify = verifier(env);
  const routes = hostedRoutes(env, 'acct-a');
  const states = [];
  for (let run = 0; run < 3; run += 1) {
    assert.equal(await runSetupRuntime(HOST, { ...cliOptions(home, routes, [], verify), onState: (event) => states.push(event) }), 0);
  }
  assert.equal(verify.calls.length, 3, 'verified on every start');
  assert.deepEqual([...new Set(states.map((event) => `${event.stage}:${event.state}`))], ['credential.checked:valid']);
  assert.equal(routes.calls.some((call) => call.startsWith('POST')), false, 'repeated startup never issues credentials');
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials').get().n, before);
});

test('verification is read-only: it records no heartbeat and never marks the device ready', async () => {
  const { sqlite, env } = store();
  const { minted, home } = await recoveredDevice(env, sqlite);
  sqlite.prepare("UPDATE terminal_instances SET status='offline', last_seen_at=111 WHERE id=?").run(minted.instanceId);
  await runSetupRuntime(HOST, cliOptions(home, hostedRoutes(env, 'acct-a'), [], verifier(env)));
  const row = sqlite.prepare('SELECT status,last_seen_at FROM terminal_instances WHERE id=?').get(minted.instanceId);
  assert.equal(row.status, 'offline');
  assert.equal(row.last_seen_at, 111);
});

test('confirmed credential drift (server refuses the saved credential) recovers the same connection', async () => {
  const { sqlite, env } = store();
  const { minted, home } = await recoveredDevice(env, sqlite);
  const saved = readMachineConfig(home, stateEnv(home));
  // Another computer (or an earlier recovery) rotated the credential: ours is now stale.
  const rotation = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  await redeemMachineEnrollment(env, { code: rotation.code });
  assert.equal(await authenticateMachine(env, saved.credential), null);

  const routes = hostedRoutes(env, 'acct-a');
  const output = [];
  const states = [];
  assert.equal(await runSetupRuntime(HOST, { ...cliOptions(home, routes, output, verifier(env)), onState: (event) => states.push(event.stage + ':' + (event.state || '')) }), 0, output.join(''));
  assert.deepEqual(states, ['credential.checked:rejected', 'credential.recovered:']);
  assert.ok(routes.calls.includes(`POST /api/machines/${minted.connectionId}/rotate`));
  assert.equal(routes.calls.includes('POST /api/machines'), false);
  const fresh = readMachineConfig(home, stateEnv(home));
  assert.notEqual(fresh.credential, saved.credential);
  assert.equal(fresh.connectionId, minted.connectionId);
  assert.equal((await authenticateMachine(env, fresh.credential)).connectionId, minted.connectionId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connections').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 1);
});

test('an unverifiable credential (server unreachable) is never treated as drift', async () => {
  const { sqlite, env } = store();
  const { home } = await recoveredDevice(env, sqlite);
  const before = readMachineConfig(home, stateEnv(home)).credential;
  const routes = hostedRoutes(env, 'acct-a');
  assert.equal(await runSetupRuntime(HOST, cliOptions(home, routes, [], verifier(env, { unreachable: true }))), 0);
  assert.equal(routes.calls.some((call) => call.startsWith('POST')), false);
  assert.equal(readMachineConfig(home, stateEnv(home)).credential, before);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 1);
});

test('missing local metadata alone is not a rejected credential: nothing is rotated without verification', async () => {
  const { sqlite, env } = store();
  const { minted, home } = await recoveredDevice(env, sqlite);
  // All local pairing metadata gone (legacy mirror + per-connection records).
  fs.rmSync(path.join(home, '.agentsam', 'machine.json'));
  fs.rmSync(path.join(home, '.agentsam', 'connections'), { recursive: true, force: true });
  const routes = hostedRoutes(env, 'acct-a');
  // Plain startup cannot enroll over a live credential and cannot silently rotate it either.
  await assert.rejects(runSetupRuntime([...HOST, '--instance-id', minted.instanceId], cliOptions(home, routes, [], verifier(env))), /machine_runtime_already_paired/);
  assert.equal(routes.calls.includes(`POST /api/machines/${minted.connectionId}/rotate`), false);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 1);
});

test('concurrent reconnects on one computer rotate once and neither invalidates the other', async () => {
  const { sqlite, env } = store();
  const { minted, home } = await recoveredDevice(env, sqlite);
  const stale = readMachineConfig(home, stateEnv(home));
  const rotation = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  await redeemMachineEnrollment(env, { code: rotation.code });
  const routes = hostedRoutes(env, 'acct-a');
  const verify = verifier(env);
  const runs = await Promise.all([1, 2, 3].map(() => runSetupRuntime(HOST, cliOptions(home, routes, [], verify))));
  assert.deepEqual(runs, [0, 0, 0]);
  assert.equal(routes.calls.filter((call) => call.endsWith('/rotate')).length, 1, 'one recovery; the rest stand down');
  const fresh = readMachineConfig(home, stateEnv(home));
  assert.notEqual(fresh.credential, stale.credential);
  assert.equal((await authenticateMachine(env, fresh.credential)).connectionId, minted.connectionId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 1);
});

test('revoked devices and credentials stay revoked: automatic recovery refuses and nothing is resurrected', async () => {
  const { sqlite, env } = store();
  const { minted } = await pairedDevice(env);
  await revokeMachineCredentials(env, 'acct-a', minted.connectionId);
  // Automatic recovery never resurrects a revoked device; only its owner's explicit re-pair does.
  await assert.rejects(rotateMachineCredential(env, 'acct-a', minted.connectionId, { refuseRevoked: true }), { code: 'machine_connection_revoked' });
  await assert.rejects(runSetupRuntime([...HOST, '--instance-id', minted.instanceId, '--recover-connection', minted.connectionId], cliOptions(fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-reconnect-')), hostedRoutes(env, 'acct-a'), [], verifier(env))), /machine_connection_revoked/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 0);
});

test('interrupted rotation has a defined recovery path: the unredeemed code is replaced and the old credential keeps working', async () => {
  const { sqlite, env } = store();
  const { minted, home } = await recoveredDevice(env, sqlite);
  const working = readMachineConfig(home, stateEnv(home));
  const interrupted = await rotateMachineCredential(env, 'acct-a', minted.connectionId); // CLI dies before redeeming
  assert.equal((await authenticateMachine(env, working.credential)).connectionId, minted.connectionId, 'old credential not revoked until the new one is redeemed');
  const routes = hostedRoutes(env, 'acct-a');
  assert.equal(await runSetupRuntime(HOST, cliOptions(home, routes, [], verifier(env))), 0);
  assert.equal(routes.calls.some((call) => call.startsWith('POST')), false, 'a valid credential is not rotated because a code is pending');
  const retry = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  await assert.rejects(redeemMachineEnrollment(env, { code: interrupted.code }), { code: 'machine_code_invalid_or_used' });
  await redeemMachineEnrollment(env, { code: retry.code });
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials WHERE revoked_at_unix IS NULL').get().n, 1);
});

test('renewing a credential keeps the customer\'s remote-access choice, so a returning run is not asked again', async () => {
  const { sqlite, env } = store();
  const { minted, home } = await recoveredDevice(env, sqlite);
  const saved = readMachineConfig(home, stateEnv(home));
  writeMachineConfig({ ...saved, remoteAccess: null }, home, stateEnv(home));
  const rotation = await rotateMachineCredential(env, 'acct-a', minted.connectionId);
  await redeemMachineEnrollment(env, { code: rotation.code });
  assert.equal(await runSetupRuntime(HOST, cliOptions(home, hostedRoutes(env, 'acct-a'), [], verifier(env))), 0);
  const renewed = readMachineConfig(home, stateEnv(home));
  assert.notEqual(renewed.credential, saved.credential);
  assert.equal(renewed.remoteAccess, null, 'explicit local-only choice survives renewal');
});
