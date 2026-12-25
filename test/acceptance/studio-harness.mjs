/**
 * An HTTP front for the REAL Local Studio machine-pairing authority.
 *
 * What is real: machine-pairing.js (enrollment, redemption, rotation, revoke,
 * heartbeat/verify) and machine-pairing-routes.js (account CRUD and its
 * authorization), over SQLite built from the real migrations.
 *
 * What is stand-in: the browser sign-in. A session id maps to an account here;
 * everything after authentication is the shipped code. Sessions are seeded
 * through the RC package's own session writer, so the CLI restores them exactly
 * as it restores a real browser session.
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { reportMachine, redeemMachineEnrollment } from '../../apps/local-studio/backend/worker/machine-pairing.js';
import { handleMachineAccountRoute } from '../../apps/local-studio/backend/worker/machine-pairing-routes.js';
import { invokeRuntimeOperation, runtimeErrorEnvelope } from '../../apps/local-studio/backend/worker/terminal-runtime-host.js';

const migrations = new URL('../../apps/local-studio/backend/migrations/', import.meta.url);

function d1(sqlite) {
  return {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      const make = (args) => ({
        bind: (...next) => make(next),
        async first() { return statement.get(...args) ?? null; },
        async all() { return { results: statement.all(...args) }; },
        async run() { const result = statement.run(...args); return { success: true, meta: { changes: Number(result.changes) } }; },
      });
      return make([]);
    },
    async batch(list) {
      const out = [];
      sqlite.exec('BEGIN');
      try { for (const item of list) out.push(await item.run()); sqlite.exec('COMMIT'); } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
      return out;
    },
  };
}

export function createStudio({ accounts = { 'sess-a': 'acct-a', 'sess-b': 'acct-b' } } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE accounts(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE tenants(id TEXT PRIMARY KEY);
    CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT);
    CREATE TABLE cloud_provider_connections (id TEXT PRIMARY KEY, owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed')));
    CREATE TABLE agentsam_capabilities(capability_key TEXT PRIMARY KEY, domain TEXT NOT NULL, verb TEXT, description TEXT, is_mutating INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1);
    INSERT INTO agentsam_capabilities(capability_key,domain,verb,is_mutating) VALUES ('terminal.read','terminal','read',0),('terminal.manage','terminal','manage',1);`);
  // The hosted runtime path reads the plugin/tool registry. Use the SDK's real migrations for it:
  // they are incremental, so each file is applied as soon as what it builds on exists.
  const sdkMigrations = new URL('../../migrations/d1/', import.meta.url);
  const pending = ['0001_agentsam_plugin_runtime.sql', '0022_agentsam_plugin_registry.sql', '0023_agentsam_plugin_install_health.sql',
    '0029_agentsam_tools_account_plugin_key_unique.sql', '20261202_plugin_built_in_and_categories.sql'];
  for (const file of pending) {
    try { sqlite.exec(readFileSync(new URL(file, sdkMigrations), 'utf8')); } catch (error) { if (!/duplicate column|already exists|no such table: main\.|error in view/.test(String(error?.message))) throw error; }
  }
  // The account policy table: the real DDL from its migration (without the legacy-table backfill that follows it).
  sqlite.exec(readFileSync(new URL('1410_agentsam_account_policy.sql', migrations), 'utf8').match(/CREATE TABLE IF NOT EXISTS agentsam_account_policy[\s\S]*?\n\);/)[0]);
  for (const file of ['1405_local_studio_terminal_schema_alignment.sql', '1487_terminal_enrollment_tokens_no_expiry.sql', '1457_agentsamd_vault_service.sql']) {
    sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  // Match deployed D1 migration 0040 (credential scopes and key provenance).
  sqlite.exec("ALTER TABLE terminal_connection_credentials ADD COLUMN scopes_json TEXT; ALTER TABLE terminal_connection_credentials ADD COLUMN issued_by_device_key_id TEXT;");
  sqlite.exec(`CREATE TABLE user_secrets (id TEXT PRIMARY KEY,account_id TEXT NOT NULL,secret_name TEXT NOT NULL,secret_value_encrypted TEXT NOT NULL,secret_type TEXT,kind TEXT,description TEXT,service_name TEXT REFERENCES agentsam_service_registry(service_name),is_active INTEGER,scopes_json TEXT,created_at INTEGER,updated_at INTEGER,metadata_json TEXT,expires_at INTEGER,UNIQUE(account_id,secret_name,service_name));`);
  for (const account of new Set(Object.values(accounts))) sqlite.prepare('INSERT INTO accounts(id) VALUES (?)').run(account);

  // The public tunnel (cloudflared, ngrok, ...) is external infrastructure: an address registered
  // by a computer is mapped here to that computer's real daemon. Everything the hosted path does
  // before the wire (connection selection, vault credential retrieval, the Runtime Protocol
  // adapter) is the real Worker code.
  const tunnels = new Map();
  const tunnelFetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const mapped = tunnels.get(url.hostname);
    const target = typeof mapped === 'function' ? mapped() : mapped;
    if (!target) throw new TypeError('fetch failed');
    return fetch(`${target}${url.pathname}${url.search}`, init);
  };
  const env = { DB: d1(sqlite), VAULT_MASTER_KEY: 'v1.' + Buffer.alloc(32, 9).toString('base64'), RUNTIME_FETCH: tunnelFetch };
  const requests = [];
  const revokedSessions = new Set();
  let server = null;
  let port = 0;

  const accountForBearer = (request) => {
    const bearer = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    return revokedSessions.has(bearer) ? null : accounts[bearer] || null;
  };

  async function handle(request) {
    const url = new URL(request.url);
    if (url.pathname === '/api/sdk/context') {
      const accountId = accountForBearer(request);
      return accountId
        ? Response.json({ authenticated: true, account_id: accountId, account: { display_name: accountId === 'acct-a' ? 'Acceptance A' : 'Acceptance B' } })
        : Response.json({ authenticated: false }, { status: 401 });
    }
    if (url.pathname === '/api/machines/report' && request.method === 'POST') {
      const credential = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      const body = await request.json().catch(() => ({}));
      try { return Response.json({ ok: true, ...await reportMachine(env, credential, body) }); } catch (error) {
        const code = String(error?.code || 'machine_request_failed');
        return Response.json({ ok: false, error: code }, { status: code === 'machine_credential_invalid' ? 401 : code === 'machine_connection_superseded' ? 409 : 400 });
      }
    }
    if (url.pathname === '/api/machines/pair' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      try { return Response.json({ ok: true, ...await redeemMachineEnrollment(env, body) }, { status: 201 }); } catch (error) {
        const code = String(error?.code || error?.message || 'machine_request_failed').slice(0, 120);
        return Response.json({ ok: false, error: code }, { status: code === 'machine_code_invalid_or_used' ? 403 : 400 });
      }
    }
    if (url.pathname === '/api/work/ide/runtime/operation' && request.method === 'POST') {
      const accountId = accountForBearer(request);
      if (!accountId) return Response.json({ ok: false, error: 'authenticated_account_required' }, { status: 401 });
      const body = await request.json().catch(() => null);
      try { return Response.json({ ok: true, result: await invokeRuntimeOperation(env, accountId, body || {}) }); } catch (error) {
        // Same status mapping as the deployed route in worker/index.js.
        const envelope = runtimeErrorEnvelope(error);
        return Response.json(envelope.body, { status: envelope.status });
      }
    }
    const routed = await handleMachineAccountRoute(request, env, { sessionAccount: async () => accountForBearer(request) });
    return routed || Response.json({ ok: false, error: 'not_found' }, { status: 404 });
  }

  const listener = (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      const request = new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
      let response;
      try { response = await handle(request); } catch (error) { response = Response.json({ ok: false, error: 'harness_error', detail: String(error?.message || error) }, { status: 500 }); }
      // The request log records method, path and status. Never headers or bodies.
      requests.push(`${req.method} ${new URL(request.url).pathname} → ${response.status}`);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    });
  };

  return {
    sqlite, env, requests, tunnels,
    get origin() { return `http://127.0.0.1:${port}`; },
    async listen(preferred = 0) {
      server = http.createServer(listener);
      await new Promise((resolve) => server.listen(preferred, '127.0.0.1', resolve));
      port = server.address().port;
      return port;
    },
    /** Simulate a network interruption: nothing is listening, connections are dropped. */
    async interrupt() { server.closeAllConnections?.(); await new Promise((resolve) => server.close(resolve)); server = null; },
    async resume() { await this.listen(port); },
    revokeSession(id) { revokedSessions.add(id); },
    async close() { if (server) { server.closeAllConnections?.(); await new Promise((resolve) => server.close(resolve)); } },
    live: (table = 'terminal_connection_credentials') => sqlite.prepare(`SELECT COUNT(*) n FROM ${table} WHERE revoked_at_unix IS NULL`).get().n,
  };
}
