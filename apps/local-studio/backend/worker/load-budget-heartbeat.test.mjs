import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { mintMachineEnrollment, redeemMachineEnrollment, reportMachine } from './machine-pairing.js';

/**
 * Load budget, 10k concurrent users: a daemon heartbeat every 30s must
 * not write on every beat. Steady state (same tunnel, already ready)
 * coalesces last_seen/last_used to one write per 120s each and skips the
 * tunnel re-stamp entirely; transitions (tunnel change, offline) still
 * write immediately. Before this budget each beat was 3 writes:
 * credential last_used, instance last_seen, tunnel metadata/endpoint.
 */
function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE tenants(id TEXT PRIMARY KEY); CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT); CREATE TABLE cloud_provider_connections (id TEXT PRIMARY KEY, owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed')));");
  sqlite.exec(readFileSync(new URL('../migrations/1405_local_studio_terminal_schema_alignment.sql', import.meta.url), 'utf8'));
  // migrations/d1/0040 credential scopes + provenance (live prod shape)
  sqlite.exec("ALTER TABLE terminal_connection_credentials ADD COLUMN scopes_json TEXT; ALTER TABLE terminal_connection_credentials ADD COLUMN issued_by_device_key_id TEXT;");
  sqlite.exec(readFileSync(new URL('../migrations/1487_terminal_enrollment_tokens_no_expiry.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/1457_agentsamd_vault_service.sql', import.meta.url), 'utf8'));
  sqlite.exec("CREATE TABLE user_secrets (id TEXT PRIMARY KEY,account_id TEXT NOT NULL,secret_name TEXT NOT NULL,secret_value_encrypted TEXT NOT NULL,secret_type TEXT,kind TEXT,description TEXT,service_name TEXT REFERENCES agentsam_service_registry(service_name),is_active INTEGER,scopes_json TEXT,created_at INTEGER,updated_at INTEGER,metadata_json TEXT,expires_at INTEGER,UNIQUE(account_id,secret_name,service_name)); INSERT INTO accounts(id) VALUES ('acct-a')");
  const stats = { statements: 0, writeStatements: 0, rowsChanged: 0 };
  const DB = {
    prepare(sql) {
      const stmt = sqlite.prepare(sql); let params = [];
      const b = {
        bind(...v) { params = v; return b; },
        first() { stats.statements += 1; return stmt.get(...params) || null; },
        all() { stats.statements += 1; return { results: stmt.all(...params) }; },
        run() {
          stats.statements += 1;
          if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)) stats.writeStatements += 1;
          const r = stmt.run(...params);
          stats.rowsChanged += Number(r.changes || 0);
          return { success: true, meta: { changes: r.changes } };
        },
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
    RUNTIME_FETCH: async () => new Response(null, { status: 204 }),
  };
  return { sqlite, env, stats };
}

test('steady-state heartbeat: 10k beats change ~zero rows', async () => {
  const { env, stats, sqlite } = fixture();
  const minted = await mintMachineEnrollment(env, 'acct-a', { name: 'Mac' });
  const paired = await redeemMachineEnrollment(env, { code: minted.code, endpointUrl: 'http://127.0.0.1:18765' });
  const tunnel = { provider: 'cloudflared', publicUrl: 'https://quiet-river.trycloudflare.com' };

  await reportMachine(env, paired.credential, { tunnel });
  const seenAt = sqlite.prepare('SELECT last_seen_at FROM terminal_instances WHERE id=?')
    .get(minted.instanceId).last_seen_at;
  assert.ok(seenAt > 0, 'first beat records liveness');

  Object.assign(stats, { statements: 0, writeStatements: 0, rowsChanged: 0 });
  for (let i = 0; i < 10_000; i += 1) {
    await reportMachine(env, paired.credential, { tunnel });
  }
  assert.equal(stats.rowsChanged, 0,
    'unchanged tunnel + fresh liveness must not dirty any row');
  assert.ok(stats.statements <= 10_000,
    `one statement per steady-state beat, saw ${stats.statements} for 10k beats`);

  // A tunnel change is a transition: it writes immediately.
  Object.assign(stats, { statements: 0, writeStatements: 0, rowsChanged: 0 });
  await reportMachine(env, paired.credential,
    { tunnel: { provider: 'cloudflared', publicUrl: 'https://new-river.trycloudflare.com' } });
  assert.ok(stats.rowsChanged >= 1, 'tunnel change writes');
  const endpoint = sqlite.prepare('SELECT endpoint_url FROM terminal_connections WHERE id=?')
    .get(minted.connectionId).endpoint_url;
  assert.equal(endpoint, 'https://new-river.trycloudflare.com');

  // Offline is a transition: tunnel clears immediately, repeat is a no-op.
  await reportMachine(env, paired.credential, { session: { state: 'offline' } });
  assert.equal(sqlite.prepare('SELECT endpoint_url,is_active FROM terminal_connections WHERE id=?')
    .get(minted.connectionId).endpoint_url, null);
  Object.assign(stats, { statements: 0, writeStatements: 0, rowsChanged: 0 });
  await reportMachine(env, paired.credential, { session: { state: 'offline' } });
  assert.equal(stats.rowsChanged, 0, 'repeated offline report is a no-op');
});
