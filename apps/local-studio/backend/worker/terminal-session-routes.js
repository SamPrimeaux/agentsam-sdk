/**
 * Account routes for recorded PTY sessions — one spine, every surface.
 *
 *   POST   /api/agent/terminal/sessions/record     record/reattach a daemon-created PTY
 *   GET    /api/agent/terminal/sessions            list the account's sessions
 *   GET    /api/agent/terminal/sessions/:id        one session (term_* row id)
 *   POST   /api/agent/terminal/sessions/:id/attach record a re-attach
 *   DELETE /api/agent/terminal/sessions/:id        kill (not detach)
 *
 * Desktop/in-app native and CLI sessions are created by the local daemon
 * first (the edge cannot reach loopback), then recorded here immediately
 * after attach. Hosted web/sandbox sessions are recorded at connect time
 * through recordHostedConnect. Either way the row is the same
 * terminal_sessions record, so a session started on desktop is listed,
 * reattached and closed from web or CLI against the same id.
 *
 * Auth: browser/desktop session, or a CLI account credential carrying
 * terminal.manage (wired by the caller as identity.cliAccount).
 * Detach (closing a socket / unmounting a pane) never reaches this route.
 */
import {
  closeTerminalSession,
  getTerminalSession,
  listTerminalSessions,
  recordTerminalSession,
  terminalSessionSurface,
  touchTerminalSessionRecord,
} from './terminal-sessions.js';

const COLLECTION_ROUTE = /^\/api\/agent\/terminal\/sessions\/?$/;
const RECORD_ROUTE = /^\/api\/agent\/terminal\/sessions\/record$/;
const SESSION_ROUTE = /^\/api\/agent\/terminal\/sessions\/([^/]+)(\/attach)?$/;
const CLOSE_REASONS = new Set(['user_closed', 'daemon_restarted', 'process_exited', 'connection_lost', 'expired', 'error']);

function clean(value) { return value == null ? '' : String(value).trim(); }

function errorResponse(error, fallback) {
  const code = clean(error?.code || error?.message) || fallback;
  const status = code === 'terminal_session_not_found' || code === 'runtime_connection_not_found' ? 404
    : code === 'terminal_session_closed' || code === 'terminal_session_expired'
      || code === 'terminal_connection_ambiguous' ? 409
      : code === 'controller_pairing_required' ? 403
      : code === 'authenticated_account_required' ? 401
        : 400;
  return Response.json({ ok: false, error: code }, { status });
}

async function execosClose(env, accountId, daemonSessionId) {
  if (!daemonSessionId) return { state: 'not_applicable' };
  if (!env.EXECOS?.fetch) return { state: 'unavailable', error: 'execos_binding_unavailable' };
  const bridgeKey = clean(env.AGENTSAM_BRIDGE_KEY);
  if (!bridgeKey) return { state: 'unavailable', error: 'execos_bridge_key_unavailable' };
  try {
    const upstream = await env.EXECOS.fetch(
      `https://execos.internal/terminal/sessions/${encodeURIComponent(daemonSessionId)}`,
      {
        method: 'DELETE',
        headers: { 'content-type': 'application/json', 'x-bridge-key': bridgeKey },
        body: JSON.stringify({ account_id: accountId, session_id: daemonSessionId }),
      },
    );
    const payload = await upstream.json().catch(() => ({}));
    const missing = clean(payload?.error?.code || payload?.error || payload?.code);
    if (upstream.status === 404 && ['pty_session_not_found', 'terminal_session_not_found'].includes(missing)) {
      return { state: 'already_gone', status: 404 };
    }
    if (upstream.ok && (upstream.status === 204 || payload?.closed === true || payload?.ok === true)) {
      return { state: 'closed', status: upstream.status };
    }
    return { state: 'failed', status: upstream.status, error: clean(payload?.error) || `execos_http_${upstream.status}` };
  } catch (error) {
    return { state: 'failed', error: clean(error?.message) || 'execos_terminal_close_failed' };
  }
}

/**
 * After ExecOS/sandbox authorizes a hosted connect, record the durable row.
 * Recording failure never hides the connect result; it is reported so the
 * UI can say the session is live but unrecorded (and retry via /record).
 */
export async function recordHostedConnect(env, accountId, requestBody = {}, payload = {}) {
  const daemonSessionId = clean(payload.session_id);
  const connectionId = clean(payload.connection_id || requestBody.connection_id);
  if (!daemonSessionId || !connectionId) {
    return {
      state: 'unavailable',
      error: 'execos_payload_missing_session_or_connection',
      terminal_session_id: null,
    };
  }
  try {
    const recorded = await recordTerminalSession(env, accountId, {
      surface: clean(requestBody.surface) || 'web',
      connection_id: connectionId,
      daemon_session_id: daemonSessionId,
      client_id: requestBody.client_id,
      pty_slot: requestBody.pty_slot,
      cwd: payload.cwd || requestBody.cwd,
      shell: payload.shell,
      cols: requestBody.cols,
      rows: requestBody.rows,
      spawn_level: requestBody.spawn_level || payload.spawn_level || 'sandbox',
      daemon_implementation: payload.daemon_implementation
        || requestBody.daemon_implementation || undefined,
    });
    return {
      state: recorded.created ? 'recorded' : 'reattached',
      terminal_session_id: recorded.session?.id || null,
      daemon_session_id: daemonSessionId,
      connection_id: recorded.session?.connection_id || connectionId,
    };
  } catch (error) {
    return {
      state: 'unavailable',
      error: clean(error?.code || error?.message) || 'terminal_session_record_failed',
      terminal_session_id: null,
      daemon_session_id: daemonSessionId,
    };
  }
}

async function resolveAccount(request, identity) {
  const session = typeof identity.sessionAccount === 'function'
    ? await identity.sessionAccount().catch(() => null) : null;
  if (session) return session;
  if (typeof identity.cliAccount === 'function') {
    return identity.cliAccount(request).catch(() => null);
  }
  return null;
}

export async function handleTerminalSessionRoute(request, env, identity = {}, options = {}) {
  const url = new URL(request.url);
  const isCollection = COLLECTION_ROUTE.test(url.pathname);
  const isRecord = RECORD_ROUTE.test(url.pathname);
  const match = !isCollection && !isRecord ? SESSION_ROUTE.exec(url.pathname) : null;
  if (!isCollection && !isRecord && !match) return null;
  const accountId = await resolveAccount(request, identity);
  if (!accountId) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  const closeExecos = options.execosClose || execosClose;

  if (isRecord) {
    if (request.method !== 'POST') {
      return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: { allow: 'POST' } });
    }
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return Response.json({ ok: false, error: 'input_invalid' }, { status: 400 });
    }
    try {
      await identity.authorizeConnection?.(accountId, body.connection_id);
      const recorded = await recordTerminalSession(env, accountId, body, options);
      return Response.json({
        ok: true,
        state: recorded.created ? 'recorded' : 'reattached',
        terminal_session_id: recorded.session?.id || null,
        daemon_session_id: recorded.session?.daemon_session_id || null,
        connection_id: recorded.session?.connection_id || null,
        surface: recorded.surface,
        session: recorded.session,
      }, { status: recorded.created ? 201 : 200 });
    } catch (error) {
      return errorResponse(error, 'terminal_session_record_failed');
    }
  }

  if (isCollection) {
    if (request.method !== 'GET') {
      return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: { allow: 'GET' } });
    }
    try {
      const sessions = await listTerminalSessions(env, accountId, {
        connection_id: url.searchParams.get('connection_id') || undefined,
        status: url.searchParams.get('status') || undefined,
        daemon_session_id: url.searchParams.get('daemon_session_id') || undefined,
      });
      const visible = identity.authorizeConnection ? (await Promise.all(sessions.map(async session => {
        try { await identity.authorizeConnection(accountId, session.connection_id); return session; }
        catch (error) { if (error?.code === 'controller_pairing_required') return null; throw error; }
      }))).filter(Boolean) : sessions;
      return Response.json({
        ok: true,
        sessions: visible.map((session) => ({ ...session, surface: terminalSessionSurface(session) })),
      });
    } catch (error) {
      return errorResponse(error, 'terminal_session_list_failed');
    }
  }

  const sessionId = decodeURIComponent(match[1]);
  const isAttach = Boolean(match[2]);

  if (isAttach) {
    if (request.method !== 'POST') {
      return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: { allow: 'POST' } });
    }
    try {
      if (identity.authorizeConnection) { const record = await getTerminalSession(env, accountId, sessionId); await identity.authorizeConnection(accountId,record.connection_id); }
      const touched = await touchTerminalSessionRecord(env, accountId, sessionId);
      return Response.json({ ok: true, ...touched });
    } catch (error) {
      return errorResponse(error, 'terminal_session_attach_failed');
    }
  }

  if (request.method === 'GET') {
    try {
      const session = await getTerminalSession(env, accountId, sessionId);
      await identity.authorizeConnection?.(accountId,session.connection_id);
      return Response.json({ ok: true, session: { ...session, surface: terminalSessionSurface(session) } });
    } catch (error) {
      return errorResponse(error, 'terminal_session_lookup_failed');
    }
  }

  if (request.method !== 'DELETE') {
    return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: { allow: 'GET, DELETE' } });
  }

  const body = await request.json().catch(() => ({}));
  const reason = CLOSE_REASONS.has(clean(body?.reason)) ? clean(body.reason) : 'user_closed';
  // Native/CLI close kills the local daemon PTY first, then settles the row
  // with daemon_closed=true so the Worker does not re-dial a loopback daemon.
  const daemonAlreadyClosed = body?.daemon_closed === true;

  let record = null;
  try {
    record = await getTerminalSession(env, accountId, sessionId);
  } catch (error) {
    if (clean(error?.code) !== 'terminal_session_not_found') {
      return errorResponse(error, 'terminal_session_lookup_failed');
    }
  }

  try { await identity.authorizeConnection?.(accountId,record?.connection_id); } catch(error) { return errorResponse(error,'controller_pairing_required'); }
  if (!record) {
    // No durable row (older hosted session): still ask ExecOS to kill its
    // side, and say plainly that no record existed.
    const execos = await closeExecos(env, accountId, sessionId);
    const ok = execos.state === 'closed' || execos.state === 'already_gone';
    return Response.json(
      { ok, record: 'not_found', session_id: sessionId, execos },
      { status: ok ? 200 : 502 },
    );
  }

  // ExecOS only owns hosted web sessions. Desktop/CLI/sandbox/rc rows close
  // through their daemon (already closed locally, or via runtime-protocol
  // inside closeTerminalSession); asking ExecOS about a pty_* it never
  // issued would report a fake axis. Legacy rows without a surface prefix
  // keep the hosted behavior they were recorded under.
  const surface = terminalSessionSurface(record);
  const execos = (!surface || surface === 'web') && record.status !== 'closed'
    ? await closeExecos(env, accountId, record.daemon_session_id)
    : { state: 'not_applicable', surface };
  const execosConfirmed = execos.state === 'closed' || execos.state === 'already_gone';
  let closed;
  try {
    closed = await closeTerminalSession(env, accountId, record.id, {
      reason,
      daemon_closed: daemonAlreadyClosed,
    }, {
      ...options,
      execosConfirmed,
      // ExecOS confirmed its side closed/gone, so a daemon 404 does not
      // rewrite a user close into daemon_restarted.
      preserveCloseReason: execos.state === 'closed' || execos.state === 'already_gone' || daemonAlreadyClosed,
    });
  } catch (error) {
    return Response.json(
      { ok: false, error: clean(error?.code || error?.message) || 'terminal_session_close_failed', execos },
      { status: 502 },
    );
  }
  return Response.json({
    ok: true,
    session_id: record.id,
    daemon_session_id: record.daemon_session_id,
    surface,
    record: 'closed',
    close_reason: closed.session?.close_reason || reason,
    daemon_closed: closed.daemon_closed === true,
    release_confirmed: closed.release_confirmed === true,
    execos,
  });
}
