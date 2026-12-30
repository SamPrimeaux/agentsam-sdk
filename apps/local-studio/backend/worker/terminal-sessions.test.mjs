import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  attachTerminalSession,
  closeTerminalSession,
  createTerminalSession,
  getTerminalSession,
  listTerminalSessions,
  readTerminalSessionOutput,
  signalTerminalSession,
  sweepExpiredTerminalSessions,
  writeTerminalSessionInput,
  syncTerminalSession,
  recordHostedTerminalSession,
  recordTerminalSession,
  touchTerminalSessionRecord,
} from './terminal-sessions.js';
import { handleTerminalSessionRoute, recordHostedConnect } from './terminal-session-routes.js';

const SCHEMA_1405 = readFileSync(new URL('../migrations/1405_local_studio_terminal_schema_alignment.sql', import.meta.url), 'utf8');
const SCHEMA_1462 = readFileSync(new URL('../migrations/1462_terminal_execution_tables_backfill.sql', import.meta.url), 'utf8');

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE accounts(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE tenants(id TEXT PRIMARY KEY);
    CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT);
    CREATE TABLE cloud_provider_connections (
      id TEXT PRIMARY KEY,
      owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed'))
    );`);
  sqlite.exec(SCHEMA_1405);
  sqlite.exec(SCHEMA_1462);
  sqlite.exec(`ALTER TABLE terminal_sessions ADD COLUMN daemon_session_id TEXT;`);
  sqlite.exec(`INSERT INTO accounts(id,status) VALUES ('acct-owner','active'),('acct-other','active');`);
  sqlite.exec(`INSERT INTO terminal_instances(id,account_id,name,provider,substrate,status,hostname,capabilities_json)
    VALUES ('tinst_imac','acct-owner','Sam iMac','local','host','ready','Sams-iMac','{"pty.sessions":true,"pty.io":true}');`);
  sqlite.exec(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,endpoint_url,auth_mode,credential_ref,is_active,is_default)
    VALUES ('conn_live','acct-owner','tinst_imac','iMac agentsamd','agentsamd','direct_https','https://imac.example.com','connection_token','cred-1',1,1);`);
  sqlite.exec(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,auth_mode,is_active)
    VALUES ('conn_naked','acct-owner','tinst_imac','iMac unpaired','agentsamd','pairing','connection_token',0);`);

  const db = {
    prepare: (sql) => {
      const stmt = sqlite.prepare(sql);
      return {
        bind: (...params) => ({
          first: () => stmt.get(...params) || null,
          all: () => ({ results: stmt.all(...params) }),
          run: () => { const info = stmt.run(...params); return { meta: { changes: Number(info.changes || 0) } }; },
        }),
        first: () => stmt.get() || null,
        all: () => ({ results: stmt.all() }),
        run: (...params) => { const info = stmt.run(...params); return { meta: { changes: Number(info.changes || 0) } }; },
      };
    },
  };
  const env = { DB: db };
  const vaultResolveImpl = async () => ({ value: 'daemon-runtime-token', source: 'vault' });
  return { env, vaultResolveImpl };
}

function daemon(daemonId = 'pty_abc123') {
  return async (url, init = {}) => {
    if (init.method === 'POST' && String(url).endsWith('/v1/pty/sessions')) {
      return jsonResponse(201, { ok: true, session: { id: daemonId, state: 'active', cwd: '/', shell: 'zsh', created_at: new Date().toISOString(), attached: false } });
    }
    if (String(url).includes('/v1/pty/sessions/') && (init.method || 'GET') === 'DELETE') {
      return jsonResponse(200, { ok: true, closed: true });
    }
    if (String(url).includes('/v1/pty/sessions/')) {
      return jsonResponse(200, { ok: true, session: { id: daemonId, state: 'active', cwd: '/', shell: 'zsh', attached: false } });
    }
    return jsonResponse(404, { ok: false, error: 'not_found' });
  };
}

test('create stores a hashed attach token and returns the raw token once', async () => {
  const { env, vaultResolveImpl } = fixture();
  const result = await createTerminalSession(env, 'acct-owner',
    { connection_id: 'conn_live', cwd: '/tmp' }, { vaultResolveImpl, daemonFetchImpl: daemon() });
  assert.match(result.session.id, /^term_/);
  assert.equal(result.session.daemon_session_id, 'pty_abc123');
  assert.equal(typeof result.attach_token, 'string');
  assert.ok(result.attach_token.length >= 32);
  assert.ok(!('auth_token_hash' in result.session));
  const stored = env.DB.prepare('SELECT auth_token_hash FROM terminal_sessions WHERE id=?').bind(result.session.id).first();
  assert.notEqual(stored.auth_token_hash, result.attach_token);
  assert.equal(stored.auth_token_hash.length, 64);
});

test('create refuses a connection with no reachable endpoint', async () => {
  const { env, vaultResolveImpl } = fixture();
  await assert.rejects(
    createTerminalSession(env, 'acct-owner', { connection_id: 'conn_naked' }, { vaultResolveImpl, daemonFetchImpl: daemon() }),
    /machine_endpoint_required/,
  );
});

test('create refuses a foreign connection id', async () => {
  const { env, vaultResolveImpl } = fixture();
  await assert.rejects(
    createTerminalSession(env, 'acct-other', { connection_id: 'conn_live' }, { vaultResolveImpl, daemonFetchImpl: daemon() }),
    /runtime_connection_not_found/,
  );
});

test('attach checks the token, expiry, and records the grant', async () => {
  const { env, vaultResolveImpl } = fixture();
  const { session, attach_token } = await createTerminalSession(env, 'acct-owner',
    { connection_id: 'conn_live' }, { vaultResolveImpl, daemonFetchImpl: daemon() });
  const attached = await attachTerminalSession(env, 'acct-owner', session.id, attach_token);
  assert.equal(attached.ok, true);
  assert.equal(attached.daemon_session_id, 'pty_abc123');
  await assert.rejects(attachTerminalSession(env, 'acct-owner', session.id, 'wrong-token'), /terminal_session_forbidden/);
  const row = await getTerminalSession(env, 'acct-owner', session.id);
  assert.ok(Number(row.last_attached_at) > 0);
});

test('attach rejects an expired session and marks it', async () => {
  const { env, vaultResolveImpl } = fixture();
  const { session, attach_token } = await createTerminalSession(env, 'acct-owner',
    { connection_id: 'conn_live', ttl_seconds: 60 }, { vaultResolveImpl, daemonFetchImpl: daemon() });
  await assert.rejects(
    attachTerminalSession(env, 'acct-owner', session.id, attach_token, { now: Date.now() / 1000 + 3600 }),
    /terminal_session_expired/,
  );
  const row = await getTerminalSession(env, 'acct-owner', session.id);
  assert.equal(row.status, 'expired');
});

test('close deletes the daemon session and records the reason', async () => {
  const { env, vaultResolveImpl } = fixture();
  const { session, attach_token } = await createTerminalSession(env, 'acct-owner',
    { connection_id: 'conn_live' }, { vaultResolveImpl, daemonFetchImpl: daemon(), now: 1_700_000_000 });
  void attach_token;
  const closed = await closeTerminalSession(env, 'acct-owner', session.id, { reason: 'user_closed' }, { vaultResolveImpl, daemonFetchImpl: daemon() });
  assert.equal(closed.session.status, 'closed');
  assert.equal(closed.session.close_reason, 'user_closed');
  assert.equal(closed.daemon_closed, true);
  await assert.rejects(attachTerminalSession(env, 'acct-owner', session.id, 'x'), /terminal_session_closed/);
});

test('close records daemon_restarted when the daemon lost the session', async () => {
  const { env, vaultResolveImpl } = fixture();
  const goneDaemon = async (url, init = {}) => {
    if ((init.method || 'GET') === 'DELETE') return jsonResponse(404, { ok: false, error: 'pty_session_not_found' });
    return daemon()(url, init);
  };
  const { session } = await createTerminalSession(env, 'acct-owner',
    { connection_id: 'conn_live' }, { vaultResolveImpl, daemonFetchImpl: daemon() });
  const closed = await closeTerminalSession(env, 'acct-owner', session.id, {}, { vaultResolveImpl, daemonFetchImpl: goneDaemon });
  assert.equal(closed.session.close_reason, 'daemon_restarted');
  assert.equal(closed.daemon_closed, false);
});

test('sync closes the row when the daemon session is gone', async () => {
  const { env, vaultResolveImpl } = fixture();
  const { session } = await createTerminalSession(env, 'acct-owner',
    { connection_id: 'conn_live' }, { vaultResolveImpl, daemonFetchImpl: daemon() });
  const goneDaemon = async () => jsonResponse(404, { ok: false, error: 'pty_session_not_found' });
  const synced = await syncTerminalSession(env, 'acct-owner', session.id, { vaultResolveImpl, daemonFetchImpl: goneDaemon });
  assert.equal(synced.session.status, 'closed');
  assert.equal(synced.note, 'daemon_session_gone');
});

test('list filters by connection and sweep expires stale rows', async () => {
  const { env, vaultResolveImpl } = fixture();
  await createTerminalSession(env, 'acct-owner', { connection_id: 'conn_live', ttl_seconds: 60 }, { vaultResolveImpl, daemonFetchImpl: daemon(), now: 1_700_000_000 });
  await createTerminalSession(env, 'acct-owner', { connection_id: 'conn_live', ttl_seconds: 3600 }, { vaultResolveImpl, daemonFetchImpl: daemon('pty_other'), now: 1_700_000_000 });
  const all = await listTerminalSessions(env, 'acct-owner', {});
  assert.equal(all.length, 2);
  const swept = await sweepExpiredTerminalSessions(env, { now: 1_700_000_000 + 120 });
  assert.equal(swept.expired, 1);
  const remaining = await listTerminalSessions(env, 'acct-owner', { status: 'active' });
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].daemon_session_id, 'pty_other');
});

function ioDaemon(seen, handler = () => jsonResponse(200, { ok: true })) {
  const base = daemon();
  return async (url, init = {}) => {
    const path = new URL(url).pathname + new URL(url).search;
    if (/\/v1\/pty\/sessions\/pty_abc123\/(input|output|signal)/.test(path)) {
      seen.push({ method: init.method || 'GET', path, body: init.body ? JSON.parse(init.body) : null, token: init.headers?.['X-Agentsamd-Token'] });
      return handler(path, init);
    }
    return base(url, init);
  };
}

test('session input, output and signal resolve the account session id to the daemon session', async () => {
  const { env, vaultResolveImpl } = fixture();
  const seen = [];
  const daemonFetchImpl = ioDaemon(seen, (path) => path.includes('/output')
    ? jsonResponse(200, { ok: true, data: 'hi', offset: 0, next_offset: 2, total: 2, state: 'running', exit_code: null, truncated: false })
    : jsonResponse(200, { ok: true, written: 3 }));
  const { session } = await createTerminalSession(env, 'acct-owner', { connection_id: 'conn_live' }, { vaultResolveImpl, daemonFetchImpl });
  const options = { vaultResolveImpl, daemonFetchImpl };

  const wrote = await writeTerminalSessionInput(env, 'acct-owner', session.id, { data: 'ls', enter: true }, options);
  assert.equal(wrote.ok, true);
  assert.equal(wrote.session_id, session.id, 'callers see the account id, never the daemon id');
  const read = await readTerminalSessionOutput(env, 'acct-owner', session.id, { offset: 0, limit: 100 }, options);
  assert.equal(read.next_offset, 2);
  assert.equal(read.data, 'hi');
  await signalTerminalSession(env, 'acct-owner', session.id, { signal: 'int' }, options);

  assert.deepEqual(seen.map((c) => [c.method, c.path]), [
    ['POST', '/v1/pty/sessions/pty_abc123/input'],
    ['GET', '/v1/pty/sessions/pty_abc123/output?offset=0&limit=100'],
    ['POST', '/v1/pty/sessions/pty_abc123/signal'],
  ]);
  assert.deepEqual(seen[0].body, { data: 'ls', enter: true });
  assert.equal(seen[0].token, 'daemon-runtime-token');
});

test('session I/O refuses other accounts, closed sessions, empty input and a vanished daemon session', async () => {
  const { env, vaultResolveImpl } = fixture();
  const seen = [];
  const daemonFetchImpl = ioDaemon(seen);
  const { session } = await createTerminalSession(env, 'acct-owner', { connection_id: 'conn_live' }, { vaultResolveImpl, daemonFetchImpl });
  const options = { vaultResolveImpl, daemonFetchImpl };

  await assert.rejects(writeTerminalSessionInput(env, 'acct-other', session.id, { data: 'x' }, options), /terminal_session_not_found/);
  await assert.rejects(writeTerminalSessionInput(env, 'acct-owner', session.id, { data: '' }, options), /terminal_session_input_required/);
  await assert.rejects(signalTerminalSession(env, 'acct-owner', session.id, {}, options), /terminal_session_signal_required/);
  assert.equal(seen.length, 0, 'rejections never reach the daemon');

  // The daemon forgot the session (restart): the ledger settles instead of looping forever.
  const gone = ioDaemon([], () => jsonResponse(404, { ok: false, error: 'pty_session_not_found' }));
  await assert.rejects(readTerminalSessionOutput(env, 'acct-owner', session.id, {}, { vaultResolveImpl, daemonFetchImpl: gone }), /terminal_session_gone/);
  const row = env.DB.prepare('SELECT status, close_reason FROM terminal_sessions WHERE id=?').bind(session.id).first();
  assert.equal(row.status, 'closed');
  assert.equal(row.close_reason, 'daemon_restarted');
  await assert.rejects(readTerminalSessionOutput(env, 'acct-owner', session.id, {}, options), /terminal_session_not_active/);
});

test('input to an exited shell reports the state instead of throwing', async () => {
  const { env, vaultResolveImpl } = fixture();
  const daemonFetchImpl = ioDaemon([], () => jsonResponse(409, { ok: false, error: 'pty_session_not_running', state: 'exited' }));
  const { session } = await createTerminalSession(env, 'acct-owner', { connection_id: 'conn_live' }, { vaultResolveImpl, daemonFetchImpl });
  const result = await writeTerminalSessionInput(env, 'acct-owner', session.id, { data: 'x' }, { vaultResolveImpl, daemonFetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'pty_session_not_running');
  assert.equal(result.state, 'exited');
});

test('hosted connect records a durable row, reconnect reattaches it, close kills it', async () => {
  const { env, vaultResolveImpl } = fixture();
  const recorded = await recordHostedConnect(env, 'acct-owner',
    { connection_id: 'conn_live', client_id: 'term_ui_1', pty_slot: 'slot_0', cols: 120, rows: 40 },
    { ok: true, ws_url: 'wss://example/pty', session_id: 'pty_hosted1', connection_id: 'conn_live', cwd: '/home/agentsam', shell: 'zsh' });
  assert.equal(recorded.state, 'recorded');
  assert.match(recorded.terminal_session_id, /^term_/);
  const row = await getTerminalSession(env, 'acct-owner', recorded.terminal_session_id);
  assert.equal(row.daemon_session_id, 'pty_hosted1');
  assert.equal(row.status, 'active');
  assert.ok(Number(row.last_attached_at) > 0);
  assert.ok(!('auth_token_hash' in row));

  // Reconnect with the same daemon session touches the same row.
  const again = await recordHostedTerminalSession(env, 'acct-owner', {
    connection_id: 'conn_live', daemon_session_id: 'pty_hosted1', cwd: '/home/agentsam/project',
  });
  assert.equal(again.created, false);
  assert.equal(again.reattached, true);
  assert.equal(again.session.id, recorded.terminal_session_id);
  assert.equal(again.session.cwd, '/home/agentsam/project');
  assert.equal((await listTerminalSessions(env, 'acct-owner', {})).length, 1);

  const touched = await touchTerminalSessionRecord(env, 'acct-owner', recorded.terminal_session_id);
  assert.equal(touched.daemon_session_id, 'pty_hosted1');
  await assert.rejects(touchTerminalSessionRecord(env, 'acct-other', recorded.terminal_session_id), /terminal_session_not_found/);

  // Explicit close through the route: record closed, daemon + ExecOS axes separate.
  const execosCalls = [];
  const response = await handleTerminalSessionRoute(
    new Request(`https://studio.example/api/agent/terminal/sessions/${recorded.terminal_session_id}`, { method: 'DELETE' }),
    env,
    { sessionAccount: async () => 'acct-owner' },
    {
      vaultResolveImpl, daemonFetchImpl: daemon('pty_hosted1'),
      execosClose: async (e, accountId, daemonSessionId) => {
        execosCalls.push([accountId, daemonSessionId]);
        return { state: 'closed', status: 200 };
      },
    },
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.record, 'closed');
  assert.equal(payload.daemon_closed, true);
  assert.equal(payload.execos.state, 'closed');
  assert.deepEqual(execosCalls, [['acct-owner', 'pty_hosted1']]);
  assert.equal((await getTerminalSession(env, 'acct-owner', recorded.terminal_session_id)).status, 'closed');

  // A closed row is never resurrected by a later record attempt.
  await assert.rejects(
    recordHostedTerminalSession(env, 'acct-owner', { connection_id: 'conn_live', daemon_session_id: 'pty_hosted1' }),
    /terminal_session_closed/,
  );
});

test('hosted record refuses foreign connections and missing ExecOS identity truthfully', async () => {
  const { env } = fixture();
  await assert.rejects(
    recordHostedTerminalSession(env, 'acct-other', { connection_id: 'conn_live', daemon_session_id: 'pty_x' }),
    /runtime_connection_not_found/,
  );
  const missing = await recordHostedConnect(env, 'acct-owner', {}, { ok: true, ws_url: 'wss://example/pty' });
  assert.equal(missing.state, 'unavailable');
  assert.equal(missing.error, 'execos_payload_missing_session_or_connection');
  const unauthenticated = await handleTerminalSessionRoute(
    new Request('https://studio.example/api/agent/terminal/sessions/term_x', { method: 'DELETE' }),
    env, { sessionAccount: async () => null },
  );
  assert.equal(unauthenticated.status, 401);
});

test('desktop native PTY records on the spine, reattaches cross-surface, closes without ExecOS', async () => {
  const { env } = fixture();
  const identity = { sessionAccount: async () => 'acct-owner' };
  // Desktop knows only runtime-auto: resolves to the default agentsamd connection.
  const recorded = await handleTerminalSessionRoute(
    new Request('https://studio.example/api/agent/terminal/sessions/record', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        surface: 'desktop', daemon_session_id: 'pty_b710desktop', client_id: 'term_local_1',
        pty_slot: 'slot_0', cols: 120, rows: 40, cwd: '/home/agentsam', shell: 'zsh',
      }),
    }), env, identity);
  assert.equal(recorded.status, 201);
  const recordedPayload = await recorded.json();
  assert.equal(recordedPayload.state, 'recorded');
  assert.equal(recordedPayload.connection_id, 'conn_live');
  assert.equal(recordedPayload.surface, 'desktop');
  const rowId = recordedPayload.terminal_session_id;
  assert.equal((await getTerminalSession(env, 'acct-owner', rowId)).client_id, 'desktop:term_local_1');

  // Web/CLI see the same row; a CLI record of the same daemon PTY reattaches it.
  const listed = await handleTerminalSessionRoute(
    new Request('https://studio.example/api/agent/terminal/sessions?status=active'), env, identity);
  const listedPayload = await listed.json();
  assert.equal(listedPayload.sessions.length, 1);
  assert.equal(listedPayload.sessions[0].id, rowId);
  assert.equal(listedPayload.sessions[0].surface, 'desktop');
  const reattached = await recordTerminalSession(env, 'acct-owner', {
    surface: 'cli', daemon_session_id: 'pty_b710desktop', connection_id: 'conn_live',
  });
  assert.equal(reattached.reattached, true);
  assert.equal(reattached.session.id, rowId);
  assert.equal((await listTerminalSessions(env, 'acct-owner', {})).length, 1);

  // Native close: daemon already killed locally, ExecOS never consulted.
  let execosCalled = false;
  const closed = await handleTerminalSessionRoute(
    new Request(`https://studio.example/api/agent/terminal/sessions/${rowId}`, {
      method: 'DELETE', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'user_closed', daemon_closed: true }),
    }), env, identity,
    { execosClose: async () => { execosCalled = true; return { state: 'closed' }; } });
  assert.equal(closed.status, 200);
  const closedPayload = await closed.json();
  assert.equal(closedPayload.execos.state, 'not_applicable');
  assert.equal(closedPayload.daemon_closed, true);
  assert.equal(execosCalled, false);
  assert.equal((await getTerminalSession(env, 'acct-owner', rowId)).status, 'closed');
});

test('record refuses ambiguous machines, foreign connections and bad surfaces truthfully', async () => {
  const { env } = fixture();
  // Second active agentsamd connection, neither default: runtime-auto must not guess.
  env.DB.prepare(`UPDATE terminal_connections SET is_default=0 WHERE id='conn_live'`).run();
  env.DB.prepare(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,auth_mode,is_active)
    VALUES ('conn_second','acct-owner','tinst_imac','Second','agentsamd','pairing','connection_token',1)`).run();
  await assert.rejects(
    recordTerminalSession(env, 'acct-owner', { surface: 'desktop', daemon_session_id: 'pty_ambig1' }),
    /terminal_connection_ambiguous/,
  );
  await assert.rejects(
    recordTerminalSession(env, 'acct-other', { surface: 'cli', daemon_session_id: 'pty_ambig1', connection_id: 'conn_live' }),
    /runtime_connection_not_found/,
  );
  await assert.rejects(
    recordTerminalSession(env, 'acct-owner', { surface: 'carrier-pigeon', daemon_session_id: 'pty_ambig1', connection_id: 'conn_live' }),
    /terminal_session_surface_invalid/,
  );
  await assert.rejects(
    recordTerminalSession(env, 'acct-owner', { surface: 'cli', daemon_session_id: 'bad id!', connection_id: 'conn_live' }),
    /daemon_session_id_invalid/,
  );
  assert.equal((await listTerminalSessions(env, 'acct-owner', {})).length, 0);
});

test('CLI credential identity lists and closes the same spine rows', async () => {
  const { env } = fixture();
  const recorded = await recordTerminalSession(env, 'acct-owner', {
    surface: 'cli', daemon_session_id: 'pty_cli_container', connection_id: 'conn_live', client_id: 'container:box1',
  });
  assert.equal(recorded.session.client_id, 'cli:container:box1');
  const identity = {
    sessionAccount: async () => null,
    cliAccount: async () => 'acct-owner',
  };
  const listed = await handleTerminalSessionRoute(
    new Request('https://studio.example/api/agent/terminal/sessions'), env, identity);
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).sessions[0].surface, 'cli');
  const closed = await handleTerminalSessionRoute(
    new Request(`https://studio.example/api/agent/terminal/sessions/${recorded.session.id}`, {
      method: 'DELETE', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'process_exited', daemon_closed: true }),
    }), env, identity);
  assert.equal((await closed.json()).close_reason, 'process_exited');
});

test('record stores daemon_implementation and spawn_level where the columns exist', async () => {
  const { env } = fixture();
  env.DB.prepare(`ALTER TABLE terminal_sessions ADD COLUMN daemon_implementation TEXT`).run();
  env.DB.prepare(`ALTER TABLE terminal_sessions ADD COLUMN spawn_level TEXT`).run();
  // Enrolled Rust daemon metadata on the connection decides when the
  // recording surface does not name the implementation itself.
  env.DB.prepare(`UPDATE terminal_connections SET provider_metadata_json=? WHERE id='conn_live'`)
    .bind(JSON.stringify({ daemon: { daemon_implementation: 'agentsam-machine-rust', language: 'rust' } })).run();
  const host = await recordTerminalSession(env, 'acct-owner', {
    surface: 'desktop', daemon_session_id: 'pty_rust_host', connection_id: 'conn_live',
  });
  assert.equal(host.session.daemon_implementation, 'rust');
  assert.equal(host.session.spawn_level, 'host');
  // Container connect: same daemon, PTY spawned inside a container.
  const container = await recordTerminalSession(env, 'acct-owner', {
    surface: 'web', daemon_session_id: 'pty_rust_box', connection_id: 'conn_live',
    spawn_level: 'container',
  });
  assert.equal(container.session.daemon_implementation, 'rust');
  assert.equal(container.session.spawn_level, 'container');
  // Explicit surface evidence wins over connection metadata.
  const explicit = await recordTerminalSession(env, 'acct-owner', {
    surface: 'cli', daemon_session_id: 'pty_go_cli', connection_id: 'conn_live',
    daemon_implementation: 'go',
  });
  assert.equal(explicit.session.daemon_implementation, 'go');
});

test('enrollment with only exec can create, attach, use and close a session via live PTY declarations', async () => {
  const { env, vaultResolveImpl } = fixture();
  env.DB.prepare('UPDATE terminal_instances SET capabilities_json=? WHERE id=?').bind('{"exec":true}', 'tinst_imac').run();
  const operations = [];
  const base = ioDaemon(operations, path => path.includes('/output')
    ? jsonResponse(200, { ok: true, data: 'hi', offset: 0, next_offset: 2, total: 2, state: 'running', exit_code: null, truncated: false })
    : jsonResponse(200, { ok: true, written: 3 }));
  let probes = 0;
  const daemonFetchImpl = async (url, init) => {
    if (String(url).endsWith('/v1/capabilities')) {
      probes++;
      assert.equal(new Headers(init.headers).get('X-Agentsamd-Token'), 'daemon-runtime-token');
      assert.equal(init.redirect, 'error');
      return jsonResponse(200, { schema: 'agentsam.runtime.v1', capabilities: { 'pty.sessions': true, 'pty.io': true } });
    }
    return base(url, init);
  };
  const options = { vaultResolveImpl, daemonFetchImpl };
  const { session, attach_token } = await createTerminalSession(env, 'acct-owner', { connection_id: 'conn_live' }, options);
  assert.equal(session.daemon_session_id, 'pty_abc123');
  assert.equal(probes, 1, 'creation needs only one discovery request');
  assert.equal((await attachTerminalSession(env, 'acct-owner', session.id, attach_token, options)).ok, true);
  assert.equal((await writeTerminalSessionInput(env, 'acct-owner', session.id, { data: 'pwd', enter: true }, options)).ok, true);
  assert.equal((await readTerminalSessionOutput(env, 'acct-owner', session.id, {}, options)).data, 'hi');
  await signalTerminalSession(env, 'acct-owner', session.id, { signal: 'int' }, options);
  const closed = await closeTerminalSession(env, 'acct-owner', session.id, {}, options);
  assert.equal(closed.session.status, 'closed');
  assert.equal(closed.daemon_closed, true);
  assert.equal(probes, 6);
  assert.equal(operations.length, 3);
  assert.equal(env.DB.prepare('SELECT capabilities_json FROM terminal_instances WHERE id=?').bind('tinst_imac').first().capabilities_json, '{"exec":true}');
});

test('unverified close never settles an active account session', async () => {
  for (const failedClose of [
    async () => { throw new Error('network unreachable'); },
    async () => jsonResponse(404, {ok:false,error:'not_found'}),
    async () => jsonResponse(200, {ok:true}),
    async () => jsonResponse(200, {ok:true,closed:true,session_id:'pty_other'}),
  ]) {
    const { env, vaultResolveImpl } = fixture();
    const { session } = await createTerminalSession(env, 'acct-owner',
      { connection_id: 'conn_live' }, { vaultResolveImpl, daemonFetchImpl: daemon() });
    const response = await handleTerminalSessionRoute(
      new Request('https://studio.example/api/agent/terminal/sessions/' + session.id, { method:'DELETE' }),
      env, { sessionAccount: async () => 'acct-owner' },
      { vaultResolveImpl, daemonFetchImpl: failedClose, execosClose: async () => ({state:'unavailable'}) },
    );
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error, 'terminal_session_close_unverified');
    assert.equal((await getTerminalSession(env,'acct-owner',session.id)).status,'active');
  }
});

test('server-confirmed termination is independent of the native close claim', async () => {
  const { env, vaultResolveImpl } = fixture();
  const { session } = await createTerminalSession(env, 'acct-owner',
    { connection_id:'conn_live' }, { vaultResolveImpl, daemonFetchImpl: daemon() });
  const confirmed = await handleTerminalSessionRoute(
    new Request('https://studio.example/api/agent/terminal/sessions/' + session.id, {method:'DELETE'}),
    env, {sessionAccount:async()=> 'acct-owner'},
    {vaultResolveImpl, daemonFetchImpl:daemon(),execosClose: async()=>({state:'unavailable'})},
  );
  assert.equal((await confirmed.json()).release_confirmed,true);

  const recorded = await recordTerminalSession(env,'acct-owner',{
    surface:'desktop', daemon_session_id:'pty_claim',connection_id:'conn_live',
  });
  const clientClaim = await handleTerminalSessionRoute(
    new Request('https://studio.example/api/agent/terminal/sessions/' + recorded.session.id, {
      method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({daemon_closed:true}),
    }),env,{sessionAccount:async()=> 'acct-owner'},
  );
  assert.equal(clientClaim.status,200);
  assert.equal((await clientClaim.json()).release_confirmed,false);
});
