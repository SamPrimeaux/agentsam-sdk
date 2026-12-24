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
  const id = clean(accountId);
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

export async function createSession({ env, agent, lane, goal, accountId, account_id, title, sessionKind = 'chat' } = {}) {
  const db = requireDb(env);
  if (db.localRuntime === true) {
    await db.ensureRuntimeMigrations();
    const id = 'asess_' + crypto.randomUUID();
    const timestamp = new Date().toISOString();
    const root = clean(env?.AGENTSAM_PROJECT_ROOT) || clean(db.projectRoot);
    const session = { schema_version:'agentsam-local-session-v1', id, agent, lane, goal:goal ?? null,
      title:clean(title) || clean(goal) || 'Agent Sam session', status:'active', project_root:root, cwd:root,
      account_id:null, conversation_id:null, sync_state:'local_only', created_at:timestamp, updated_at:timestamp };
    const unix = Math.floor(Date.parse(timestamp) / 1000);
    await db.prepare(`INSERT INTO agentsam_chat_sessions (conversation_id,title,created_at,updated_at,session_kind,state,sync_state,project_root,cwd,local_status,local_state_json)
      VALUES (?,?,?,?, 'cli','active','local_only',?,?, 'active',?)`).bind(id,session.title,unix,unix,root,root,JSON.stringify(session)).run();
    return session;
  }
  const account = requireAccount(accountId || account_id, env);
  const id = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const sessionTitle = clean(title) || clean(goal) || `${clean(agent) || 'agent'}:${clean(lane) || 'session'}`;
  await db.prepare(
    `INSERT INTO agentsam_chat_sessions
       (conversation_id, account_id, title, created_at, updated_at, message_count, session_kind, state, state_changed_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, 'active', ?)`
  ).bind(id, account, sessionTitle, now, now, 'chat', now).run();
  const row = await db.prepare('SELECT * FROM agentsam_chat_sessions WHERE conversation_id = ? AND account_id = ?').bind(id, account).first();
  return shape(row, { agent, lane, goal: goal ?? null });
}

export async function getSession({ env, sessionId, accountId, account_id } = {}) {
  if (!sessionId) return null;
  const db = requireDb(env);
  if (db.localRuntime === true) {
    await db.ensureRuntimeMigrations();
    const root = clean(env?.AGENTSAM_PROJECT_ROOT) || clean(db.projectRoot);
    const row = await db.prepare('SELECT local_state_json AS state_json FROM agentsam_chat_sessions WHERE conversation_id = ? AND project_root = ?').bind(sessionId,root).first();
    return row ? JSON.parse(row.state_json) : null;
  }
  const account = requireAccount(accountId || account_id, env);
  const row = await db.prepare('SELECT * FROM agentsam_chat_sessions WHERE conversation_id = ? AND account_id = ?').bind(sessionId, account).first();
  return row ? shape(row) : null;
}

/** Upsert a CLI/local session into the hosted graph (conversation linkage). */
export async function upsertHostedSession({ env, accountId, account_id, conversationId, title, modelKey, tokensIn = 0, tokensOut = 0, updatedAt } = {}) {
  const db = requireDb(env);
  const account = requireAccount(accountId || account_id, env);
  const id = clean(conversationId);
  if (!/^asess_[0-9a-f-]{36}$/i.test(id)) throw new Error('session_conversation_required:valid CLI session ID required');
  const now = Math.min(Math.floor(Date.now() / 1000), Math.floor(Date.parse(updatedAt) / 1000) || Math.floor(Date.now() / 1000));
  await db.prepare(
    `INSERT INTO agentsam_chat_sessions
       (conversation_id, account_id, title, created_at, updated_at, message_count, session_kind, state, state_changed_at, last_model_key, total_tokens_in, total_tokens_out)
     VALUES (?, ?, ?, ?, ?, 0, 'chat', 'active', ?, ?, ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET
       title = excluded.title, updated_at = excluded.updated_at,
       last_model_key = excluded.last_model_key,
       total_tokens_in = MAX(agentsam_chat_sessions.total_tokens_in, excluded.total_tokens_in),
       total_tokens_out = MAX(agentsam_chat_sessions.total_tokens_out, excluded.total_tokens_out)
       WHERE agentsam_chat_sessions.account_id = excluded.account_id
         AND agentsam_chat_sessions.state = 'active'
         AND agentsam_chat_sessions.updated_at <= excluded.updated_at`
  ).bind(id, account, clean(title) || 'Agent Sam session', now, now, now, clean(modelKey) || null,
    Math.max(0, Number(tokensIn) || 0), Math.max(0, Number(tokensOut) || 0)).run();
  const row = await getSession({ env, sessionId: id, accountId: account });
  if (!row || row.state !== 'active') throw new Error('session_not_found');
  return row;
}
