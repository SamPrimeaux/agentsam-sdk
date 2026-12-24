/**
 * Hosted agent sessions — real tables only.
 *
 * Canonical store: agentsam_chat_sessions (conversation_id PK, account_id FK).
 * auth_sessions remains the authentication session SSOT; this module never
 * mints auth sessions. No runtime DDL, no KV authority: if the D1 binding or
 * account is missing, fail closed instead of inventing a shadow store.
 */
function clean(v) { return v == null ? '' : String(v).trim(); }

function requireDb(env) {
  if (!env?.DB?.prepare) throw new Error('session_store_unavailable:env.DB binding required');
  return env.DB;
}
function requireAccount(accountId, env) {
  const id = clean(accountId) || clean(env?.AGENTSAM_ACCOUNT_ID);
  if (!id) throw new Error('session_account_required:account_id');
  return id;
}
function shape(row, extra = {}) {
  return {
    id: row.conversation_id,
    conversation_id: row.conversation_id,
    account_id: row.account_id,
    agent: extra.agent ?? null,
    lane: extra.lane ?? null,
    goal: extra.goal ?? row.title ?? null,
    title: row.title,
    status: row.state === 'active' ? 'created' : row.state,
    state: row.state,
    session_kind: row.session_kind,
    created_at: new Date(Number(row.created_at) * 1000).toISOString(),
    updated_at: new Date(Number(row.updated_at) * 1000).toISOString(),
  };
}

export async function createSession({ env, agent, lane, goal, accountId, account_id, title, sessionKind = 'agent' } = {}) {
  const db = requireDb(env);
  const account = requireAccount(accountId || account_id, env);
  const id = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const sessionTitle = clean(title) || clean(goal) || `${clean(agent) || 'agent'}:${clean(lane) || 'session'}`;
  await db.prepare(
    `INSERT INTO agentsam_chat_sessions
       (conversation_id, account_id, title, created_at, updated_at, message_count, session_kind, state, state_changed_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, 'active', ?)`
  ).bind(id, account, sessionTitle, now, now, clean(sessionKind) || 'agent', now).run();
  const row = await db.prepare('SELECT * FROM agentsam_chat_sessions WHERE conversation_id = ?').bind(id).first();
  return shape(row, { agent, lane, goal: goal ?? null });
}

export async function getSession({ env, sessionId, accountId, account_id } = {}) {
  if (!sessionId) return null;
  const db = requireDb(env);
  const account = clean(accountId || account_id) || clean(env?.AGENTSAM_ACCOUNT_ID);
  const row = account
    ? await db.prepare('SELECT * FROM agentsam_chat_sessions WHERE conversation_id = ? AND account_id = ?').bind(sessionId, account).first()
    : await db.prepare('SELECT * FROM agentsam_chat_sessions WHERE conversation_id = ?').bind(sessionId).first();
  return row ? shape(row) : null;
}

/** Upsert a CLI/local session into the hosted graph (conversation linkage). */
export async function upsertHostedSession({ env, accountId, account_id, conversationId, title, modelKey, tokensIn = 0, tokensOut = 0 } = {}) {
  const db = requireDb(env);
  const account = requireAccount(accountId || account_id, env);
  const id = clean(conversationId);
  if (!id) throw new Error('session_conversation_required');
  const now = Math.floor(Date.now() / 1000);
  await db.prepare(
    `INSERT INTO agentsam_chat_sessions
       (conversation_id, account_id, title, created_at, updated_at, message_count, session_kind, state, state_changed_at, last_model_key, total_tokens_in, total_tokens_out)
     VALUES (?, ?, ?, ?, ?, 0, 'cli', 'active', ?, ?, ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET
       title = excluded.title, updated_at = excluded.updated_at,
       last_model_key = excluded.last_model_key,
       total_tokens_in = excluded.total_tokens_in,
       total_tokens_out = excluded.total_tokens_out`
  ).bind(id, account, clean(title) || 'Agent Sam session', now, now, now, clean(modelKey) || null,
    Math.max(0, Number(tokensIn) || 0), Math.max(0, Number(tokensOut) || 0)).run();
  return getSession({ env, sessionId: id, accountId: account });
}
