/**
 * CLI agent sessions are account sessions, not local-only records.
 * Local SQLite is the mirror/outbox; the remote account DB
 * (agentsam_chat_sessions via /api/studio/chats) is session truth.
 * Uses the existing hosted chat route — no new table or schema.
 */
import { accountContext, hostedRequest } from '../remote-control/hosted-account.js';

const clean = (v) => (v == null ? '' : String(v).trim());
const lastSyncAt = new Map();
export const REMOTE_SESSION_SYNC_THROTTLE_MS = 5_000;

export async function syncSessionToRemote(session, options = {}) {
  const id = clean(session?.id);
  if (!/^asess_[0-9a-f-]{36}$/i.test(id)) return { ok: false, skipped: 'invalid_session_id' };
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  if (!options.force && nowMs - (lastSyncAt.get(id) || 0) < REMOTE_SESSION_SYNC_THROTTLE_MS) {
    return { ok: true, skipped: 'throttled' };
  }
  lastSyncAt.set(id, nowMs);
  const ctx = options.context || await (options.accountContextImpl || accountContext)({}, 'agentsam shell');
  const payload = await (options.hostedRequestImpl || hostedRequest)(
    ctx,
    `/api/studio/chats/${encodeURIComponent(id)}/messages`,
    {
      method: 'PUT',
      fetchImpl: options.fetchImpl,
      body: {
        // CLI transcript/continuation stays in the local mirror for now;
        // the remote row is the durable account session record. Never
        // fabricate transcript messages to create it.
        messages: [],
        title: clean(session.title) || 'Agent Sam session',
        sessionKind: 'chat',
        lastModelKey: clean(session.model_key || session.provider_model_id) || undefined,
      },
    },
  );
  return { ok: true, id, remote: payload };
}

export function syncSessionToRemoteQuietly(session, options = {}) {
  return syncSessionToRemote(session, options).catch((error) => ({
    ok: false,
    error: error?.code || error?.message || String(error),
  }));
}

export async function listRemoteSessions(options = {}) {
  const ctx = options.context || await (options.accountContextImpl || accountContext)({}, 'agentsam resume');
  const payload = await (options.hostedRequestImpl || hostedRequest)(
    ctx,
    '/api/studio/chats?kind=chat&limit=100',
    { fetchImpl: options.fetchImpl },
  );
  const rows = Array.isArray(payload?.chats) ? payload.chats : [];
  return rows
    .filter((row) => /^asess_[0-9a-f-]{36}$/i.test(clean(row?.id || row?.conversation_id)))
    .map((row) => ({
      id: clean(row.id || row.conversation_id),
      title: clean(row.title) || 'Agent Sam session',
      model_key: clean(row.last_model_key || row.lastModelKey) || null,
      cwd: clean(row.cwd) || '',
      status: clean(row.state) || 'active',
      updated_at: row.updated_at || row.updatedAt || null,
      remote: true,
    }));
}

export function mergeSessionLists(local = [], remote = []) {
  const byId = new Map();
  for (const row of remote) byId.set(row.id, { ...row, remote_only: true });
  for (const row of local) byId.set(row.id, { ...byId.get(row.id), ...row, remote: byId.has(row.id), remote_only: false });
  return [...byId.values()].sort((a, b) => Date.parse(b.updated_at || 0) - Date.parse(a.updated_at || 0));
}
