/**
 * Account-scoped PTY session lifecycle over terminal_sessions — the one
 * session spine every surface records into (desktop, web, CLI, rc, sandbox).
 *
 * A row is the account's record of a daemon PTY session. Identity is
 * (account_id, connection_id, daemon_session_id): the same daemon PTY seen
 * from any surface resolves to the same row, so list / reattach / close agree
 * cross-surface. The daemon session id lives in daemon_session_id (migration
 * 1463); the originating surface rides the existing client_id column as a
 * `surface:client` prefix — no extra column, no second table.
 *
 * Two creation mechanisms, one record:
 *  - Worker-created (rc.session.start): the Worker calls the daemon's
 *    POST /v1/pty/sessions through runtime-protocol, then writes the row.
 *  - Daemon-created (desktop/in-app native websocket, CLI container shell,
 *    hosted ExecOS/sandbox connect): the daemon mints the PTY id first
 *    (the edge cannot reach a loopback daemon to create it), and the surface
 *    records it immediately after attach via recordTerminalSession. A record
 *    failure never kills a live shell; it is reported so the UI/CLI can say
 *    the session is live but unrecorded.
 *
 * Detach (socket close, pane unmount) never closes the row; explicit close,
 * shell exit, daemon restart and expiry do. Streaming attach stays on the
 * daemon websocket; this module never releases the daemon runtime token.
 */
import { createAccountProviderCredentialResolver } from './provider-credential-runtime.js';
import { createRuntimeClient } from '../../../../packages/runtime-protocol/src/client.js';
import { connectionDaemon } from '../../../../packages/runtime-protocol/src/daemon.js';

const RUNTIME_TOKEN_PURPOSE = 'terminal.runtime';
const DEFAULT_TTL_SECONDS = 24 * 3600;
const MAX_TTL_SECONDS = 7 * 24 * 3600;

function clean(value) { return value == null ? '' : String(value).trim(); }
function fail(code) { const error = new Error(code); error.code = code; throw error; }
function nowSeconds(now) { return Math.floor(Number.isFinite(Number(now)) ? Number(now) : Date.now() / 1000); }

async function shaHex(value) {
  const bytes = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomToken(bytes = 32) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return [...raw].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Surfaces that may originate a PTY session. Anything else is refused, never guessed. */
export const TERMINAL_SESSION_SURFACES = Object.freeze(['desktop', 'web', 'cli', 'rc', 'sandbox']);

export function normalizeTerminalSurface(value, fallback = null) {
  const surface = clean(value).toLowerCase();
  if (TERMINAL_SESSION_SURFACES.includes(surface)) return surface;
  if (!surface && fallback) return fallback;
  fail('terminal_session_surface_invalid');
}

/** client_id carries `surface:client` so one column answers "where did this session start". */
export function surfaceClientId(surface, clientId) {
  const client = clean(clientId).slice(0, 96);
  const prefix = `${surface}:`;
  if (!client) return prefix + 'default';
  return client.startsWith(prefix) ? client : prefix + client;
}

export function terminalSessionSurface(row) {
  const clientId = clean(row?.client_id);
  const surface = clientId.split(':')[0]?.toLowerCase();
  return TERMINAL_SESSION_SURFACES.includes(surface) ? surface : null;
}

/**
 * daemon_implementation is the plain language name of the daemon that minted
 * the PTY ('go' | 'rust' | 'python' | ...), so a session started after the
 * advanced Rust choice records 'rust'. Explicit input wins (the surface that
 * attached knows what it spawned); otherwise the connection's enrolled daemon
 * metadata decides. Unknown stays null — never assumed Go.
 */
export function normalizeDaemonImplementationValue(value) {
  const raw = clean(value).toLowerCase();
  if (!raw) return null;
  if (raw === 'agentsamd-go' || raw === 'go') return 'go';
  if (raw === 'agentsam-machine-rust' || raw === 'agentsam-machine' || raw === 'rust') return 'rust';
  if (raw === 'agentsamd-python' || raw === 'python') return 'python';
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(raw) ? raw : null;
}

function parseJsonObject(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

export function daemonImplementationFor(connection, input = {}) {
  const explicit = normalizeDaemonImplementationValue(
    input.daemon_implementation || input.daemonImplementation,
  );
  if (explicit) return explicit;
  const metadata = {
    ...parseJsonObject(connection?.metadata_json),
    ...parseJsonObject(connection?.provider_metadata_json),
    ...parseJsonObject(connection?.metadata),
  };
  // Only enrolled daemon metadata is evidence. The adapter name alone
  // ('agentsamd') is a protocol, not an implementation — assuming Go from
  // it would misrecord every Rust session whose enrollment predates the
  // metadata, so that case stays null.
  const declared = metadata.daemon && typeof metadata.daemon === 'object'
    ? metadata.daemon : metadata;
  if (!declared.daemon_implementation && !declared.daemonImplementation
    && !declared.language && !declared.implementation) {
    return null;
  }
  const daemon = connectionDaemon({ ...connection, metadata });
  return normalizeDaemonImplementationValue(daemon?.language || daemon?.id);
}

/** Where the PTY was spawned: host daemon directly, or inside a container/sandbox it hosts. */
export function spawnLevelFor(input = {}, surface = 'web') {
  const explicit = clean(input.spawn_level || input.spawnLevel).toLowerCase();
  if (['host', 'container', 'sandbox'].includes(explicit)) return explicit;
  if (surface === 'sandbox') return 'sandbox';
  return 'host';
}

// Prod terminal_sessions carries daemon_implementation/spawn_level (the
// prod-only revision 1497 partially reconciled); repo migrations do not yet.
// Record into the columns only where they exist so neither schema breaks,
// and cache the probe per database handle.
const sessionColumnsCache = new WeakMap();
async function terminalSessionColumns(env) {
  const db = env?.DB;
  if (!db) return new Set();
  if (!sessionColumnsCache.has(db)) {
    sessionColumnsCache.set(db, (async () => {
      try {
        const info = await db.prepare('PRAGMA table_info(terminal_sessions)').all();
        return new Set((info?.results || []).map((row) => row.name));
      } catch { return new Set(); }
    })());
  }
  return sessionColumnsCache.get(db);
}

async function withDaemonColumns(env, row, connection, input, surface) {
  const columns = await terminalSessionColumns(env);
  if (columns.has('daemon_implementation')) {
    row.daemon_implementation = daemonImplementationFor(connection, input);
  }
  if (columns.has('spawn_level')) {
    row.spawn_level = spawnLevelFor(input, surface);
  }
  return row;
}

export async function findOwnedConnection(env, accountId, connectionId) {
  const id = clean(connectionId);
  if (!/^conn_[a-z0-9]+$/i.test(id)) fail('machine_connection_id_required');
  const row = await env.DB.prepare(
    'SELECT tc.*, ti.provider AS instance_provider, ti.substrate AS instance_substrate, ' +
    'ti.lifecycle AS instance_lifecycle, ti.status AS instance_status, ' +
    'ti.capabilities_json AS instance_capabilities_json ' +
    'FROM terminal_connections tc JOIN terminal_instances ti ' +
    'ON ti.id=tc.instance_id AND ti.account_id=tc.account_id ' +
    'WHERE tc.account_id=? AND tc.id=? LIMIT 1'
  ).bind(clean(accountId), id).first();
  if (!row) fail('runtime_connection_not_found');
  const connection = {
    ...row,
    provider: row.provider || row.instance_provider,
    substrate: row.substrate || row.instance_substrate,
    lifecycle: row.lifecycle || row.instance_lifecycle,
    status: row.status || row.instance_status || row.health_status,
    capabilities_json: row.capabilities_json || row.instance_capabilities_json,
    connectionId: row.id,
    instanceId: row.instance_id,
    runtimeAdapter: row.runtime_adapter,
    endpointUrl: clean(row.endpoint_url),
    credentialRef: row.credential_ref || null,
    isActive: Number(row.is_active) === 1,
  };
  return connection;
}

async function ownedRuntimeConnection(env, accountId, connectionId) {
  const connection = await findOwnedConnection(env, accountId, connectionId);
  if (!connection.endpointUrl) fail('machine_endpoint_required');
  if (!connection.isActive) fail('machine_disabled');
  return connection;
}

async function resolveRuntimeToken(env, accountId, credentialRef, resolverImpl) {
  if (!credentialRef) return null;
  try {
    const resolve = resolverImpl || ((query) => {
      const resolver = createAccountProviderCredentialResolver(env, accountId, { actor: 'agentsam:terminal-sessions' });
      return resolver.resolveById({ accountId, credentialId: credentialRef, purpose: RUNTIME_TOKEN_PURPOSE, actor: 'agentsam:terminal-sessions' });
    });
    const credential = await resolve({ accountId, credentialId: credentialRef });
    return credential?.value || null;
  } catch {
    return null;
  }
}

function createSessionRuntime(env, options = {}) {
  const query =
    'SELECT tc.*, ti.provider AS instance_provider, ti.substrate AS instance_substrate, ' +
    'ti.lifecycle AS instance_lifecycle, ti.status AS instance_status, ' +
    'ti.capabilities_json AS instance_capabilities_json ' +
    'FROM terminal_connections tc JOIN terminal_instances ti ' +
    'ON ti.id=tc.instance_id AND ti.account_id=tc.account_id WHERE tc.account_id=?';
  return createRuntimeClient({
    connectionStore: {
      async list({ accountId }) {
        const result = await env.DB.prepare(query).bind(clean(accountId)).all();
        return (result?.results || []).map((row) => ({
          ...row,
          provider: row.provider || row.instance_provider,
          substrate: row.substrate || row.instance_substrate,
          lifecycle: row.lifecycle || row.instance_lifecycle,
          status: row.status || row.instance_status || row.health_status,
          capabilities_json: row.capabilities_json && row.capabilities_json !== '{}' ? row.capabilities_json : row.instance_capabilities_json,
        }));
      },
    },
    credentialResolver: async (query, connection) => {
      const value = await resolveRuntimeToken(
        env,
        query?.accountId,
        connection?.credential_ref || connection?.credentialRef || query?.credentialRef,
        options.vaultResolveImpl,
      );
      return value ? { value } : null;
    },
    fetch: options.daemonFetchImpl || globalThis.fetch,
  });
}

async function invokeSessionRuntime(env, accountId, connectionId, operation, input, options = {}) {
  const runtime = createSessionRuntime(env, options);
  return runtime.invoke({ accountId, connectionId, operation, input });
}

function publicSession(row) {
  if (!row) return null;
  const { auth_token_hash, ...rest } = row;
  return rest;
}

export async function createTerminalSession(env, accountId, input = {}, options = {}) {
  const owner = clean(accountId);
  if (!owner) fail('authenticated_account_required');
  const connection = await ownedRuntimeConnection(env, owner, input.connection_id || input.connectionId);

  const cols = Number.isInteger(input.cols) && input.cols > 0 ? input.cols : 220;
  const rows = Number.isInteger(input.rows) && input.rows > 0 ? input.rows : 50;
  const slot = clean(input.pty_slot || input.ptySlot) || 'primary';
  if (!/^[a-z0-9_-]{1,32}$/i.test(slot)) fail('terminal_session_slot_invalid');
  const ttl = Number.isFinite(Number(input.ttl_seconds || input.ttlSeconds)) ? Math.floor(Number(input.ttl_seconds || input.ttlSeconds)) : DEFAULT_TTL_SECONDS;
  if (ttl < 60 || ttl > MAX_TTL_SECONDS) fail('terminal_session_ttl_invalid');

  const runtime = createSessionRuntime(env, options);
  const target = await runtime.select({
    accountId: owner,
    connectionId: connection.id,
  });
  let created;
  try {
    created = await runtime.invoke({
      accountId: owner,
      connectionId: target.id,
      operation: 'terminal.sessions.create',
      input: { cwd: clean(input.cwd) || undefined, cols, rows },
    });
  } catch (error) {
    if (error?.code === 'runtime_operation_unsupported') throw error;
    fail('daemon_session_rejected:' + clean(error?.code || error?.message || 'runtime_operation_failed').slice(0, 80));
  }
  const daemonSession = created?.session || created;
  if (!daemonSession?.id) fail('daemon_session_rejected:session_id_missing');

  const attachToken = randomToken(32);
  const now = nowSeconds(options.now);
  const row = {
    account_id: owner,
    instance_id: connection.instanceId,
    connection_id: connection.connectionId,
    client_id: surfaceClientId(normalizeTerminalSurface(input.surface, 'rc'), input.client_id || input.clientId),
    pty_slot: slot,
    status: 'active',
    shell: clean(daemonSession.shell) || 'sh',
    cwd: clean(daemonSession.cwd) || clean(input.cwd) || null,
    cols, rows,
    auth_token_hash: await shaHex(attachToken),
    expires_at: now + ttl,
    daemon_session_id: String(daemonSession.id),
    created_at: now,
    updated_at: now,
  };
  await withDaemonColumns(env, row, connection, input, normalizeTerminalSurface(input.surface, 'rc'));
  const columns = Object.keys(row);
  await env.DB.prepare('INSERT INTO terminal_sessions(' + columns.join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ')')
    .bind(...columns.map((key) => row[key])).run();
  const saved = await env.DB.prepare('SELECT * FROM terminal_sessions WHERE account_id=? AND connection_id=? AND daemon_session_id=?')
    .bind(owner, connection.connectionId, row.daemon_session_id).first();
  return { session: publicSession(saved), attach_token: attachToken, daemon_session: daemonSession };
}

export async function getTerminalSession(env, accountId, sessionId) {
  const row = await env.DB.prepare('SELECT * FROM terminal_sessions WHERE id=? AND account_id=?')
    .bind(clean(sessionId), clean(accountId)).first();
  if (!row) fail('terminal_session_not_found');
  return publicSession(row);
}

export async function listTerminalSessions(env, accountId, query = {}) {
  const owner = clean(accountId);
  if (!owner) fail('authenticated_account_required');
  const clauses = ['account_id=?'];
  const binds = [owner];
  if (clean(query.connection_id || query.connectionId)) { clauses.push('connection_id=?'); binds.push(clean(query.connection_id || query.connectionId)); }
  if (clean(query.status)) { clauses.push('status=?'); binds.push(clean(query.status)); }
  if (clean(query.daemon_session_id || query.daemonSessionId)) { clauses.push('daemon_session_id=?'); binds.push(clean(query.daemon_session_id || query.daemonSessionId)); }
  const rows = await env.DB.prepare(`SELECT * FROM terminal_sessions WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 100`)
    .bind(...binds).all();
  return (rows?.results || []).map(publicSession);
}

export async function syncTerminalSession(env, accountId, sessionId, options = {}) {
  const row = await env.DB.prepare('SELECT * FROM terminal_sessions WHERE id=? AND account_id=?')
    .bind(clean(sessionId), clean(accountId)).first();
  if (!row) fail('terminal_session_not_found');
  if (row.status === 'closed' || row.status === 'expired') return { session: publicSession(row), daemon: null };
  let connection;
  try {
    connection = await ownedRuntimeConnection(env, clean(accountId), row.connection_id);
  } catch {
    return { session: publicSession(row), daemon: null, note: 'connection_detached' };
  }
  let live;
  try {
    live = await invokeSessionRuntime(env, clean(accountId), connection.connectionId, 'terminal.sessions.get', {
      session_id: row.daemon_session_id,
    }, options);
  } catch (error) {
    const code = clean(error?.code);
    if (error?.status === 404 && code === 'pty_session_not_found') {
      const now = nowSeconds(options.now);
      await env.DB.prepare("UPDATE terminal_sessions SET status='closed',close_reason='daemon_restarted',closed_at=?,updated_at=? WHERE id=? AND account_id=?")
        .bind(now, now, row.id, clean(accountId)).run();
      return { session: publicSession({ ...row, status: 'closed', close_reason: 'daemon_restarted', closed_at: now }), daemon: null, note: 'daemon_session_gone' };
    }
    return { session: publicSession(row), daemon: null, note: 'daemon_unreachable' };
  }
  const daemonSession = live?.session || live || null;
  return { session: publicSession(row), daemon: daemonSession };
}

export async function attachTerminalSession(env, accountId, sessionId, presentedToken, options = {}) {
  const row = await env.DB.prepare('SELECT * FROM terminal_sessions WHERE id=? AND account_id=?')
    .bind(clean(sessionId), clean(accountId)).first();
  if (!row) fail('terminal_session_not_found');
  if (row.status !== 'active' && row.status !== 'idle') fail('terminal_session_closed');
  const now = nowSeconds(options.now);
  if (Number(row.expires_at) <= now) {
    await env.DB.prepare(`UPDATE terminal_sessions SET status='expired',updated_at=? WHERE id=? AND account_id=?`)
      .bind(now, row.id, clean(accountId)).run();
    fail('terminal_session_expired');
  }
  const presentedHash = await shaHex(clean(presentedToken));
  if (presentedHash !== row.auth_token_hash) fail('terminal_session_forbidden');
  const runtime = createSessionRuntime(env, options);
  await runtime.select({ accountId: clean(accountId), connectionId: row.connection_id, operation: 'terminal.sessions.get' });
  await env.DB.prepare('UPDATE terminal_sessions SET last_attached_at=?,updated_at=? WHERE id=? AND account_id=?')
    .bind(now, now, row.id, clean(accountId)).run();
  return { ok: true, session_id: row.id, daemon_session_id: row.daemon_session_id, connection_id: row.connection_id };
}

const CLOSE_REASONS = new Set(['user_closed', 'daemon_restarted', 'process_exited', 'connection_lost', 'expired', 'error']);

async function daemonSessionCall(env, accountId, sessionId, action, { method = 'GET', body, query, ...options } = {}) {
  const owner = clean(accountId);
  if (!owner) fail('authenticated_account_required');
  const row = await env.DB.prepare('SELECT * FROM terminal_sessions WHERE id=? AND account_id=?')
    .bind(clean(sessionId), owner).first();
  if (!row) fail('terminal_session_not_found');
  if (row.status !== 'active') fail('terminal_session_not_active');
  if (row.expires_at && Number(row.expires_at) <= nowSeconds(options.now)) fail('terminal_session_expired');
  await ownedRuntimeConnection(env, owner, row.connection_id);

  const operation = action === 'input' ? 'terminal.sessions.input'
    : action === 'output' ? 'terminal.sessions.output'
      : action === 'signal' ? 'terminal.sessions.signal'
        : null;
  if (!operation) fail('runtime_operation_unsupported');
  const input = {
    session_id: row.daemon_session_id,
    ...(query || {}),
    ...(body || {}),
  };
  let response;
  try {
    response = await invokeSessionRuntime(env, owner, row.connection_id, operation, input, options);
  } catch (error) {
    const code = clean(error?.code);
    if (error?.status === 404 && code === 'pty_session_not_found') {
      const now = nowSeconds(options.now);
      await env.DB.prepare("UPDATE terminal_sessions SET status='closed',close_reason='daemon_restarted',closed_at=?,updated_at=? WHERE id=? AND account_id=?")
        .bind(now, now, row.id, owner).run();
      fail('terminal_session_gone');
    }
    if (error?.status === 409 || code === 'http_409') {
      const { ok: _ok, ...rest } = error.result || {};
      return { ...rest, session_id: row.id, ok: false };
    }
    fail('daemon_session_rejected:' + clean(code || error?.message || 'runtime_operation_failed').slice(0, 80));
  }
  return { ...response, session_id: row.id, ok: response?.ok !== false };
}

/** POST input to the PTY. `enter` appends a newline. Returns ok:false with the session state when it already exited. */
export async function writeTerminalSessionInput(env, accountId, sessionId, input = {}, options = {}) {
  const data = input.data == null ? '' : String(input.data);
  if (!data && input.enter !== true) fail('terminal_session_input_required');
  return daemonSessionCall(env, accountId, sessionId, 'input', {
    ...options, method: 'POST', body: { data, enter: input.enter === true },
  });
}

/** Read buffered PTY output from an absolute byte offset; keep next_offset for the following read. */
export async function readTerminalSessionOutput(env, accountId, sessionId, input = {}, options = {}) {
  return daemonSessionCall(env, accountId, sessionId, 'output', {
    ...options, query: { offset: input.offset, limit: input.limit },
  });
}

export async function signalTerminalSession(env, accountId, sessionId, input = {}, options = {}) {
  const signal = clean(input.signal);
  if (!signal) fail('terminal_session_signal_required');
  return daemonSessionCall(env, accountId, sessionId, 'signal', { ...options, method: 'POST', body: { signal } });
}

export async function closeTerminalSession(env, accountId, sessionId, input = {}, options = {}) {
  const row = await env.DB.prepare('SELECT * FROM terminal_sessions WHERE id=? AND account_id=?')
    .bind(clean(sessionId), clean(accountId)).first();
  if (!row) fail('terminal_session_not_found');
  if (row.status === 'closed') return { session: publicSession(row), daemon_closed: false, release_confirmed: false };
  const reason = CLOSE_REASONS.has(clean(input.reason)) ? clean(input.reason) : 'user_closed';
  // Native/CLI clients can settle their own local-close receipt for backward
  // compatibility. This is reported, not independently verified. ExecOS
  // evidence is supplied by the server-side route, never from request JSON.
  const clientReported = input.daemon_closed === true || input.daemonClosed === true;
  const execosConfirmed = options.execosConfirmed === true;
  let daemonClosed = clientReported || execosConfirmed;
  let daemonGone = false;
  let independentlyConfirmed = execosConfirmed;
  try {
    const connection = daemonClosed ? null : await ownedRuntimeConnection(env, clean(accountId), row.connection_id);
    if (connection && row.daemon_session_id) {
      const closed = await invokeSessionRuntime(env, clean(accountId), row.connection_id, 'terminal.sessions.close', {
        session_id: row.daemon_session_id,
      }, options);
      // A bare successful transport response or an unrelated session is not
      // proof of termination. All current Go/Rust/Python PTY daemons return
      // closed:true and a session id (older releases omit the id).
      daemonClosed = closed?.closed === true
        && (!closed.session_id || closed.session_id === row.daemon_session_id);
      independentlyConfirmed = daemonClosed;
    }
  } catch (error) {
    daemonClosed = false;
    // Generic HTTP 404 could be an absent route or a stale tunnel, not a
    // missing session. The daemon's precise PTY code is required as evidence.
    daemonGone = error?.status === 404 && clean(error?.code) === 'pty_session_not_found';
    independentlyConfirmed = daemonGone;
  }
  if (!daemonClosed && !daemonGone) fail('terminal_session_close_unverified');
  const now = nowSeconds(options.now);
  const finalReason = daemonGone && reason === 'user_closed' && !options.preserveCloseReason
    ? 'daemon_restarted' : reason;
  await env.DB.prepare("UPDATE terminal_sessions SET status='closed',close_reason=?,closed_at=?,updated_at=? WHERE id=? AND account_id=?")
    .bind(finalReason, now, now, row.id, clean(accountId)).run();
  return { session: publicSession({ ...row, status: 'closed', close_reason: finalReason, closed_at: now }),
    daemon_closed: daemonClosed, release_confirmed: independentlyConfirmed };
}

export async function sweepExpiredTerminalSessions(env, options = {}) {
  const now = nowSeconds(options.now);
  const result = await env.DB.prepare(`UPDATE terminal_sessions SET status='expired',close_reason='expired',closed_at=?,updated_at=? WHERE status IN ('active','idle') AND expires_at<=?`)
    .bind(now, now, now).run();
  return { expired: Number(result?.meta?.changes || 0), at: now };
}

/**
 * Resolve which owned connection a daemon-created session belongs to.
 * An explicit connection_id must be owned (foreign ids are refused, never
 * silently remapped). Desktop/in-app native sessions often only know
 * "runtime-auto": they resolve to the account's agentsamd connection —
 * the default active one, else the single active one. Zero or several
 * candidates is a truthful error, never a guess at someone's machine.
 */
export async function resolveRecordConnection(env, accountId, connectionId) {
  const requested = clean(connectionId);
  if (requested && requested !== 'runtime-auto') {
    return findOwnedConnection(env, accountId, requested);
  }
  const rows = await env.DB.prepare(
    'SELECT tc.id, tc.instance_id, tc.is_default FROM terminal_connections tc ' +
    'WHERE tc.account_id=? AND tc.runtime_adapter=? AND tc.is_active=1 ' +
    'ORDER BY tc.is_default DESC, tc.priority ASC, tc.id ASC',
  ).bind(clean(accountId), 'agentsamd').all();
  const candidates = rows?.results || [];
  if (!candidates.length) fail('terminal_connection_unresolved');
  const defaults = candidates.filter((row) => Number(row.is_default) === 1);
  if (defaults.length === 1) return findOwnedConnection(env, accountId, defaults[0].id);
  if (candidates.length === 1) return findOwnedConnection(env, accountId, candidates[0].id);
  fail('terminal_connection_ambiguous');
}

/**
 * Record (or re-attach to) the durable terminal_sessions row for a PTY the
 * daemon already created — desktop/in-app native websocket, CLI container
 * shell, hosted ExecOS/sandbox connect. Idempotent per
 * (account, connection, daemon_session_id): a reconnect from any surface
 * touches last_attached_at on the same row. Detach never closes the row;
 * a closed/expired row is never resurrected. No daemon call is made here
 * and no attach token is returned (the daemon/ExecOS grant already
 * authorized the attach; the stored hash is of an unreturned random value).
 */
export async function recordTerminalSession(env, accountId, input = {}, options = {}) {
  const owner = clean(accountId);
  if (!owner) fail('authenticated_account_required');
  const daemonSessionId = clean(input.daemon_session_id || input.daemonSessionId || input.session_id);
  if (!daemonSessionId) fail('daemon_session_id_required');
  if (!/^[a-z0-9][a-z0-9_-]{2,127}$/i.test(daemonSessionId)) fail('daemon_session_id_invalid');
  const surface = normalizeTerminalSurface(input.surface, 'web');
  const connection = await resolveRecordConnection(env, owner, input.connection_id || input.connectionId);
  const now = nowSeconds(options.now);
  const existing = await env.DB.prepare(
    'SELECT * FROM terminal_sessions WHERE account_id=? AND connection_id=? AND daemon_session_id=? ORDER BY created_at DESC LIMIT 1',
  ).bind(owner, connection.connectionId, daemonSessionId).first();
  if (existing) {
    if (existing.status === 'closed') fail('terminal_session_closed');
    if (existing.status === 'expired' || (existing.expires_at && Number(existing.expires_at) <= now)) {
      fail('terminal_session_expired');
    }
    const columns = await terminalSessionColumns(env);
    const fill = columns.has('daemon_implementation')
      ? ',daemon_implementation=COALESCE(daemon_implementation,?)' : '';
    const fillSpawn = columns.has('spawn_level')
      ? ',spawn_level=COALESCE(spawn_level,?)' : '';
    const binds = [now, now, clean(input.cwd) || null, clean(input.shell) || null];
    if (fill) binds.push(daemonImplementationFor(connection, input));
    if (fillSpawn) binds.push(spawnLevelFor(input, surface));
    await env.DB.prepare(
      "UPDATE terminal_sessions SET status='active',last_attached_at=?,updated_at=?,cwd=COALESCE(?,cwd),shell=COALESCE(?,shell)"
      + fill + fillSpawn + " WHERE id=? AND account_id=?",
    ).bind(...binds, existing.id, owner).run();
    const saved = await env.DB.prepare('SELECT * FROM terminal_sessions WHERE id=? AND account_id=?')
      .bind(existing.id, owner).first();
    return { session: publicSession(saved), created: false, reattached: true, surface: terminalSessionSurface(saved) || surface };
  }
  const cols = Number.isInteger(input.cols) && input.cols > 0 ? input.cols : 220;
  const rows = Number.isInteger(input.rows) && input.rows > 0 ? input.rows : 50;
  const slot = clean(input.pty_slot || input.ptySlot) || 'primary';
  if (!/^[a-z0-9_-]{1,32}$/i.test(slot)) fail('terminal_session_slot_invalid');
  const row = {
    account_id: owner,
    instance_id: connection.instanceId,
    connection_id: connection.connectionId,
    client_id: surfaceClientId(surface, input.client_id || input.clientId),
    pty_slot: slot,
    status: 'active',
    shell: clean(input.shell) || 'sh',
    cwd: clean(input.cwd) || null,
    cols, rows,
    auth_token_hash: await shaHex(randomToken(32)),
    expires_at: now + DEFAULT_TTL_SECONDS,
    daemon_session_id: daemonSessionId,
    last_attached_at: now,
    created_at: now,
    updated_at: now,
  };
  await withDaemonColumns(env, row, connection, input, surface);
  const columns = Object.keys(row);
  await env.DB.prepare('INSERT INTO terminal_sessions(' + columns.join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ')')
    .bind(...columns.map((key) => row[key])).run();
  const saved = await env.DB.prepare(
    'SELECT * FROM terminal_sessions WHERE account_id=? AND connection_id=? AND daemon_session_id=? ORDER BY created_at DESC LIMIT 1',
  ).bind(owner, connection.connectionId, daemonSessionId).first();
  return { session: publicSession(saved), created: true, reattached: false, surface };
}

/** Hosted-connect spelling of recordTerminalSession (ExecOS/sandbox payloads). */
export async function recordHostedTerminalSession(env, accountId, input = {}, options = {}) {
  return recordTerminalSession(env, accountId, { surface: 'web', ...input }, options);
}

/** Owner-scoped attach touch for a recorded session (detach is not close). */
export async function touchTerminalSessionRecord(env, accountId, sessionId, options = {}) {
  const owner = clean(accountId);
  if (!owner) fail('authenticated_account_required');
  const row = await env.DB.prepare('SELECT * FROM terminal_sessions WHERE id=? AND account_id=?')
    .bind(clean(sessionId), owner).first();
  if (!row) fail('terminal_session_not_found');
  if (row.status === 'closed') fail('terminal_session_closed');
  const now = nowSeconds(options.now);
  if (row.expires_at && Number(row.expires_at) <= now) {
    await env.DB.prepare("UPDATE terminal_sessions SET status='expired',updated_at=? WHERE id=? AND account_id=?")
      .bind(now, row.id, owner).run();
    fail('terminal_session_expired');
  }
  await env.DB.prepare("UPDATE terminal_sessions SET status='active',last_attached_at=?,updated_at=? WHERE id=? AND account_id=?")
    .bind(now, now, row.id, owner).run();
  return { ok: true, session_id: row.id, daemon_session_id: row.daemon_session_id, connection_id: row.connection_id, last_attached_at: now };
}
