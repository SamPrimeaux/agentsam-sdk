/**
 * Browser-session routes for recorded PTY sessions.
 *
 *   DELETE /api/agent/terminal/sessions/:id        kill (not detach)
 *   POST   /api/agent/terminal/sessions/:id/attach record a re-attach
 *
 * :id is the terminal_sessions row id when one was recorded at hosted
 * connect time. Closing kills the daemon process through the existing
 * terminal-sessions lifecycle and, for hosted sessions, also asks ExecOS
 * to close its side. ExecOS is a separate Worker whose session API is not
 * in this repo: the DELETE below mirrors its /terminal/connect surface and
 * its result is reported as its own axis, never merged into a fake success.
 * Detach (closing a socket / unmounting a pane) never reaches this route.
 */
import {
  closeTerminalSession,
  getTerminalSession,
  recordHostedTerminalSession,
  touchTerminalSessionRecord,
} from './terminal-sessions.js';

const SESSION_ROUTE = /^\/api\/agent\/terminal\/sessions\/([^/]+)(\/attach)?$/;

function clean(value) { return value == null ? '' : String(value).trim(); }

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
    if (upstream.ok || upstream.status === 404) {
      return { state: upstream.status === 404 ? 'already_gone' : 'closed', status: upstream.status };
    }
    return { state: 'failed', status: upstream.status, error: clean(payload?.error) || `execos_http_${upstream.status}` };
  } catch (error) {
    return { state: 'failed', error: clean(error?.message) || 'execos_terminal_close_failed' };
  }
}

/**
 * After ExecOS authorizes a hosted connect, record the durable row.
 * Recording failure never hides the connect result; it is reported so the
 * UI can say the session is live but unrecorded.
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
    const recorded = await recordHostedTerminalSession(env, accountId, {
      connection_id: connectionId,
      daemon_session_id: daemonSessionId,
      client_id: requestBody.client_id,
      pty_slot: requestBody.pty_slot,
      cwd: payload.cwd || requestBody.cwd,
      shell: payload.shell,
      cols: requestBody.cols,
      rows: requestBody.rows,
    });
    return {
      state: recorded.created ? 'recorded' : 'reattached',
      terminal_session_id: recorded.session?.id || null,
      daemon_session_id: daemonSessionId,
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

export async function handleTerminalSessionRoute(request, env, identity = {}, options = {}) {
  const url = new URL(request.url);
  const match = SESSION_ROUTE.exec(url.pathname);
  if (!match) return null;
  const accountId = typeof identity.sessionAccount === 'function'
    ? await identity.sessionAccount().catch(() => null) : null;
  if (!accountId) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  const sessionId = decodeURIComponent(match[1]);
  const isAttach = Boolean(match[2]);
  const closeExecos = options.execosClose || execosClose;

  if (isAttach) {
    if (request.method !== 'POST') {
      return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: { allow: 'POST' } });
    }
    try {
      const touched = await touchTerminalSessionRecord(env, accountId, sessionId);
      return Response.json({ ok: true, ...touched });
    } catch (error) {
      const code = clean(error?.code || error?.message) || 'terminal_session_attach_failed';
      const status = code === 'terminal_session_not_found' ? 404 : code === 'terminal_session_closed' || code === 'terminal_session_expired' ? 409 : 400;
      return Response.json({ ok: false, error: code }, { status });
    }
  }

  if (request.method !== 'DELETE') {
    return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: { allow: 'DELETE' } });
  }

  let record = null;
  try {
    record = await getTerminalSession(env, accountId, sessionId);
  } catch (error) {
    if (clean(error?.code) !== 'terminal_session_not_found') {
      return Response.json({ ok: false, error: clean(error?.code) || 'terminal_session_lookup_failed' }, { status: 400 });
    }
  }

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

  const execos = await closeExecos(env, accountId, record.daemon_session_id);
  let closed;
  try {
    closed = await closeTerminalSession(env, accountId, record.id, { reason: 'user_closed' }, {
      ...options,
      // ExecOS confirmed its side closed/gone, so a daemon 404 does not
      // rewrite a user close into daemon_restarted.
      preserveCloseReason: execos.state === 'closed' || execos.state === 'already_gone',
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
    record: 'closed',
    daemon_closed: closed.daemon_closed === true,
    execos,
  });
}
