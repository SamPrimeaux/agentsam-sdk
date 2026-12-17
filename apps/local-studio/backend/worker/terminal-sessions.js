/**
 * Account-scoped PTY session lifecycle over terminal_sessions.
 *
 * A row is the account's record of a daemon PTY session: it is created only
 * after the daemon accepts POST /v1/pty/sessions, and it is closed when the
 * daemon confirms DELETE (or reports the session gone). The daemon session id
 * lives in daemon_session_id (migration 1463); the attach token is stored as
 * a hash and returned raw exactly once at creation.
 *
 * Streaming attach (the /v1/pty websocket) stays local to the daemon until a
 * Worker-side proxy exists; attachTerminalSession records the grant (token
 * check + last_attached_at) but never releases the daemon runtime token.
 */
import { createAccountProviderCredentialResolver } from './provider-credential-runtime.js';

const TOKEN_HEADER = 'X-Agentsamd-Token';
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

export async function findOwnedConnection(env, accountId, connectionId) {
  const id = clean(connectionId);
  if (!/^conn_[a-z0-9]+$/i.test(id)) fail('machine_connection_id_required');
  const row = await env.DB.prepare(`SELECT c.id,c.instance_id,c.runtime_adapter,c.transport,c.credential_ref,c.endpoint_url,c.is_active
      FROM terminal_connections c WHERE c.account_id=? AND c.id=?`).bind(clean(accountId), id).first();
  if (!row || clean(row.runtime_adapter).toLowerCase() !== 'agentsamd') fail('agentsamd_machine_not_found');
  return {
    connectionId: row.id,
    instanceId: row.instance_id,
    runtimeAdapter: row.runtime_adapter,
    transport: row.transport,
    endpointUrl: clean(row.endpoint_url),
    credentialRef: row.credential_ref || null,
    isActive: Number(row.is_active) === 1,
  };
}

async function ownedAgentsamdConnection(env, accountId, connectionId) {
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

async function daemonRequest(endpoint, token, path, { method = 'GET', body, fetchImpl } = {}) {
  const fetchFn = fetchImpl || fetch;
  const url = `${String(endpoint).replace(/\/+$/, '')}${path}`;
  let response;
  try {
    response = await fetchFn(url, {
      method,
      headers: { [TOKEN_HEADER]: token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined,
    });
  } catch (error) {
    fail(`daemon_unreachable:${clean(error?.message).slice(0, 120) || 'fetch failed'}`);
  }
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}

function publicSession(row) {
  if (!row) return null;
  const { auth_token_hash, ...rest } = row;
  return rest;
}

export async function createTerminalSession(env, accountId, input = {}, options = {}) {
  const owner = clean(accountId);
  if (!owner) fail('authenticated_account_required');
  const connection = await ownedAgentsamdConnection(env, owner, input.connection_id || input.connectionId);
  const token = await resolveRuntimeToken(env, owner, connection.credentialRef, options.vaultResolveImpl);
  if (!token) fail('runtime_credential_missing');

  const cols = Number.isInteger(input.cols) && input.cols > 0 ? input.cols : 220;
  const rows = Number.isInteger(input.rows) && input.rows > 0 ? input.rows : 50;
  const slot = clean(input.pty_slot || input.ptySlot) || 'primary';
  if (!/^[a-z0-9_-]{1,32}$/i.test(slot)) fail('terminal_session_slot_invalid');
  const ttl = Number.isFinite(Number(input.ttl_seconds || input.ttlSeconds)) ? Math.floor(Number(input.ttl_seconds || input.ttlSeconds)) : DEFAULT_TTL_SECONDS;
  if (ttl < 60 || ttl > MAX_TTL_SECONDS) fail('terminal_session_ttl_invalid');

  const created = await daemonRequest(connection.endpointUrl, token, '/v1/pty/sessions', {
    method: 'POST', body: { cwd: clean(input.cwd) || undefined, cols, rows }, fetchImpl: options.daemonFetchImpl,
  });
  if (created.status !== 201 || !created.payload?.session?.id) {
    fail(`daemon_session_rejected:${clean(created.payload?.error || created.status).slice(0, 80)}`);
  }
  const daemonSession = created.payload.session;

  const attachToken = randomToken(32);
  const now = nowSeconds(options.now);
  const row = {
    account_id: owner,
    instance_id: connection.instanceId,
    connection_id: connection.connectionId,
    client_id: clean(input.client_id || input.clientId) || null,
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
  const columns = Object.keys(row);
  await env.DB.prepare(`INSERT INTO terminal_sessions(${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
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
  const rows = await env.DB.prepare(`SELECT * FROM terminal_sessions WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 100`)
    .bind(...binds).all();
  return (rows?.results || []).map(publicSession);
}

export async function syncTerminalSession(env, accountId, sessionId, options = {}) {
  const row = await env.DB.prepare('SELECT * FROM terminal_sessions WHERE id=? AND account_id=?')
    .bind(clean(sessionId), clean(accountId)).first();
  if (!row) fail('terminal_session_not_found');
  if (row.status === 'closed' || row.status === 'expired') return { session: publicSession(row), daemon: null };
  let connection = null;
  try {
    connection = await findOwnedConnection(env, clean(accountId), row.connection_id);
  } catch {
    return { session: publicSession(row), daemon: null, note: 'connection_detached' };
  }
  if (!connection.endpointUrl) {
    return { session: publicSession(row), daemon: null, note: 'connection_detached' };
  }
  const token = await resolveRuntimeToken(env, clean(accountId), connection.credentialRef, options.vaultResolveImpl);
  if (!token) return { session: publicSession(row), daemon: null, note: 'credential_unavailable' };
  const live = await daemonRequest(connection.endpointUrl, token, `/v1/pty/sessions/${encodeURIComponent(row.daemon_session_id)}`, { fetchImpl: options.daemonFetchImpl });
  if (live.status === 404) {
    const now = nowSeconds(options.now);
    await env.DB.prepare(`UPDATE terminal_sessions SET status='closed',close_reason='daemon_restarted',closed_at=?,updated_at=? WHERE id=? AND account_id=?`)
      .bind(now, now, row.id, clean(accountId)).run();
    return { session: publicSession({ ...row, status: 'closed', close_reason: 'daemon_restarted', closed_at: now }), daemon: null, note: 'daemon_session_gone' };
  }
  if (!live.payload?.session) return { session: publicSession(row), daemon: null, note: 'daemon_unreachable' };
  return { session: publicSession(row), daemon: live.payload.session };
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
  const connection = await ownedAgentsamdConnection(env, owner, row.connection_id);
  const token = await resolveRuntimeToken(env, owner, connection.credentialRef, options.vaultResolveImpl);
  if (!token) fail('runtime_credential_missing');
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query || {})) if (value !== undefined && value !== null) params.set(key, String(value));
  const suffix = params.size ? `?${params}` : '';
  const response = await daemonRequest(
    connection.endpointUrl, token,
    `/v1/pty/sessions/${encodeURIComponent(row.daemon_session_id)}/${action}${suffix}`,
    { method, body, fetchImpl: options.daemonFetchImpl },
  );
  if (response.status === 404) {
    // The daemon no longer has this session (restart or prune): settle the ledger row.
    const now = nowSeconds(options.now);
    await env.DB.prepare(`UPDATE terminal_sessions SET status='closed',close_reason='daemon_restarted',closed_at=?,updated_at=? WHERE id=? AND account_id=?`)
      .bind(now, now, row.id, owner).run();
    fail('terminal_session_gone');
  }
  if (response.status >= 400 && response.status !== 409) {
    fail(`daemon_session_rejected:${clean(response.payload?.error || response.status).slice(0, 80)}`);
  }
  const { ok: _ok, ...rest } = response.payload || {};
  return { ...rest, session_id: row.id, ok: response.status < 400 };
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
  if (row.status === 'closed') return { session: publicSession(row), daemon_closed: false };
  const reason = CLOSE_REASONS.has(clean(input.reason)) ? clean(input.reason) : 'user_closed';
  let daemonClosed = false;
  let daemonGone = false;
  try {
    let connection = null;
    try {
      connection = await findOwnedConnection(env, clean(accountId), row.connection_id);
    } catch {
      connection = null;
    }
    const token = connection?.endpointUrl
      ? await resolveRuntimeToken(env, clean(accountId), connection.credentialRef, options.vaultResolveImpl)
      : null;
    if (connection?.endpointUrl && token && row.daemon_session_id) {
      const closed = await daemonRequest(connection.endpointUrl, token, `/v1/pty/sessions/${encodeURIComponent(row.daemon_session_id)}`, { method: 'DELETE', fetchImpl: options.daemonFetchImpl });
      daemonClosed = closed.status === 200;
      daemonGone = closed.status === 404;
    }
  } catch {
    daemonClosed = false;
  }
  const now = nowSeconds(options.now);
  const finalReason = daemonGone && reason === 'user_closed' ? 'daemon_restarted' : reason;
  await env.DB.prepare(`UPDATE terminal_sessions SET status='closed',close_reason=?,closed_at=?,updated_at=? WHERE id=? AND account_id=?`)
    .bind(finalReason, now, now, row.id, clean(accountId)).run();
  return { session: publicSession({ ...row, status: 'closed', close_reason: finalReason, closed_at: now }), daemon_closed: daemonClosed };
}

export async function sweepExpiredTerminalSessions(env, options = {}) {
  const now = nowSeconds(options.now);
  const result = await env.DB.prepare(`UPDATE terminal_sessions SET status='expired',close_reason='expired',closed_at=?,updated_at=? WHERE status IN ('active','idle') AND expires_at<=?`)
    .bind(now, now, now).run();
  return { expired: Number(result?.meta?.changes || 0), at: now };
}
