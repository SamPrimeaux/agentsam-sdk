import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { findCliProjectRoot } from './cli-preferences.js';
import { runtimeDatabasePath, SQLITE_RUNTIME_CAPABILITIES } from '../local/runtime-store.js';
import { createLocalSqliteDatabaseSync } from '../local/sqlite.js';
import { applyRuntimeMigrationsSync } from '../local/migrations.js';
import { upsertHostedSession } from './sessions.js';
import { studioRequest } from '../remote-control/studio-client.js';
import { DEFAULT_DAEMON_ADDRESS, readMachineConfig, runtimeTokenPath } from '../remote-control/machine-connection.js';

export const LOCAL_SESSION_SCHEMA = 'agentsam-local-session-v1';

function clean(value) { return value == null ? '' : String(value).trim(); }
function now() { return new Date().toISOString(); }

export function localSessionDirectory(options = {}) {
  const home = path.resolve(clean(options.home) || clean(options.env?.HOME) || clean(options.env?.USERPROFILE) || os.homedir());
  return path.join(home, '.agentsam', 'sessions');
}

export function createLocalSessionId() {
  return `asess_${randomUUID()}`;
}

export function sessionTitleFromInput(input, maxChars = 72) {
  const compact = clean(input).replace(/\s+/g, ' ');
  if (!compact) return 'New Agent Sam session';
  return compact.length <= maxChars ? compact : `${compact.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function validateSessionId(sessionId) {
  const id = clean(sessionId);
  if (!/^asess_[0-9a-f-]{36}$/i.test(id)) throw new Error(`invalid_session_id:${id || 'empty'}`);
  return id;
}

function filenameFor(sessionId, options = {}) {
  return path.join(localSessionDirectory(options), `${validateSessionId(sessionId)}.json`);
}

function projectRoot(value = {}, options = {}) {
  return findCliProjectRoot(options.projectRoot || value.project_root || value.cwd || options.cwd || process.cwd());
}

function withSessionDb(root, fn) {
  const db = createLocalSqliteDatabaseSync(runtimeDatabasePath(root));
  try {
    applyRuntimeMigrationsSync(db);
    return fn(db);
  } finally {
    db.close();
  }
}

function safeProviderState(value) {
  if (!value || typeof value !== 'object') return {};
  // Opaque response IDs allow provider-side continuation. Message arrays and
  // compaction input can carry prompts, tool output, or credential values.
  return {
    ...(clean(value.provider) ? { provider: clean(value.provider) } : {}),
    ...(clean(value.previous_response_id) ? { previous_response_id: clean(value.previous_response_id) } : {}),
    ...(value.has_compacted_input === true ? { has_compacted_input: true } : {}),
  };
}

function safeLastError(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    code: clean(value.code) || null,
    kind: clean(value.kind) || null,
    source: clean(value.source) || null,
  };
}

function safeUsageSnapshot(value) {
  if (!value || typeof value !== 'object') return null;
  const inputTokens = Number(value.current_context?.input_tokens);
  const windowTokens = Number(value.current_context?.window_tokens);
  return {
    estimate_kind: value.estimate_kind === 'provider' ? 'provider' : 'local',
    current_context: {
      input_tokens: Number.isFinite(inputTokens) ? Math.max(0, inputTokens) : 0,
      window_tokens: Number.isFinite(windowTokens) ? Math.max(0, windowTokens) : null,
    },
  };
}

function normalizeUsage(value = {}) {
  return {
    input_tokens: Number(value.input_tokens || 0),
    output_tokens: Number(value.output_tokens || 0),
    cached_input_tokens: Number(value.cached_input_tokens || 0),
    cache_write_tokens: Number(value.cache_write_tokens || 0),
    reasoning_tokens: Number(value.reasoning_tokens || 0),
  };
}

function normalizeCostBreakdown(value = {}) {
  return {
    input: Number(value.input || 0),
    cached_input: Number(value.cached_input || 0),
    cache_write: Number(value.cache_write || 0),
    output: Number(value.output || 0),
  };
}

export function localSessionElapsedMs(session = {}, at = Date.now()) {
  const accumulated = Math.max(0, Number(session.active_elapsed_ms || 0));
  const startedAt = Date.parse(clean(session.active_started_at));
  if (clean(session.status) !== 'active' || !Number.isFinite(startedAt)) return accumulated;
  return accumulated + Math.max(0, Number(at) - startedAt);
}

export function normalizeLocalSession(value = {}) {
  const createdAt = clean(value.created_at) || now();
  const status = clean(value.status) || 'active';
  const updatedAt = clean(value.updated_at) || createdAt;
  const root = projectRoot(value);
  const dbPath = runtimeDatabasePath(root);
  const relativeDbPath = path.relative(root, dbPath);
  return {
    schema_version: LOCAL_SESSION_SCHEMA,
    id: validateSessionId(value.id || createLocalSessionId()),
    status,
    project_root: root,
    storage: { runtime: 'sqlite', path: relativeDbPath.startsWith('..') ? dbPath : relativeDbPath, remote: clean(value.conversation_id) && value.sync_state === 'synced' ? { table: 'agentsam_chat_sessions', conversation_id: clean(value.conversation_id) } : null, capabilities: SQLITE_RUNTIME_CAPABILITIES },
    cwd: path.resolve(clean(value.cwd) || process.cwd()),
    title: clean(value.title) || 'Agent Sam session',
    last_input: null,
    created_at: createdAt,
    updated_at: updatedAt,
    active_elapsed_ms: Math.max(0, Number(value.active_elapsed_ms || 0)),
    active_started_at: clean(value.active_started_at) || (status === 'active' ? updatedAt : null),
    model_key: clean(value.model_key) || null,
    provider_model_id: clean(value.provider_model_id) || null,
    reasoning_effort: clean(value.reasoning_effort) || null,
    requested_service_tier: clean(value.requested_service_tier) || null,
    actual_service_tier: clean(value.actual_service_tier) || null,
    provider_state: safeProviderState(value.provider_state),
    latest_compaction: value.latest_compaction ? {
      compaction_id: clean(value.latest_compaction.compaction_id) || null,
      provider: clean(value.latest_compaction.provider) || null,
      model: clean(value.latest_compaction.model) || null,
      created_at: clean(value.latest_compaction.created_at) || null,
      usage: normalizeUsage(value.latest_compaction.usage),
      cost_usd: Number(value.latest_compaction.cost_usd || 0),
    } : null,
    auto_compact: value.auto_compact !== false,
    usage_snapshot: safeUsageSnapshot(value.usage_snapshot),
    cumulative_usage: normalizeUsage(value.cumulative_usage || {}),
    total_cost_usd: Number(value.total_cost_usd || 0),
    hosted_spend_run_id: clean(value.hosted_spend_run_id) || null,
    account_id: clean(value.account_id) || null,
    conversation_id: clean(value.conversation_id) || null,
    agent_run_id: clean(value.agent_run_id) || clean(value.hosted_spend_run_id) || null,
    terminal_session_id: clean(value.terminal_session_id) || null,
    sync_state: clean(value.sync_state) || (clean(value.account_id) ? 'pending' : 'local_only'),
    cost_breakdown_usd: normalizeCostBreakdown(value.cost_breakdown_usd || {}),
    approved_projected_call_cost_usd: Number(value.approved_projected_call_cost_usd || 0),
    last_error: safeLastError(value.last_error),
  };
}

export function saveLocalSession(session, options = {}) {
  const normalized = normalizeLocalSession({ ...session, project_root: projectRoot(session, options), updated_at: now(), sync_state:session.account_id?'pending':'local_only' });
  const compactedInput = session.provider_state?.compacted_input;
  const serialized = Array.isArray(compactedInput) ? JSON.stringify(compactedInput) : null;
  if (serialized && Buffer.byteLength(serialized) > 10 * 1024 * 1024) throw new Error('provider_continuation_too_large');
  if (serialized) normalized.provider_state.has_compacted_input = true;
  withSessionDb(normalized.project_root, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = db.prepare('SELECT account_id FROM agentsam_project_sessions WHERE id=?').get(normalized.id);
      if (previous?.account_id && previous.account_id !== normalized.account_id) throw new Error('session_account_mismatch');
      db.prepare(`
        INSERT INTO agentsam_project_sessions (id, project_root, cwd, status, title, state_json, created_at, updated_at, account_id, conversation_id, agent_run_id, terminal_session_id, sync_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          cwd = excluded.cwd, status = excluded.status, title = excluded.title,
          state_json = excluded.state_json, updated_at = excluded.updated_at,
          account_id = excluded.account_id, conversation_id = excluded.conversation_id,
          agent_run_id = excluded.agent_run_id, terminal_session_id = excluded.terminal_session_id,
          sync_state = excluded.sync_state
      `).run(normalized.id, normalized.project_root, normalized.cwd, normalized.status,
        normalized.title, JSON.stringify(normalized), normalized.created_at, normalized.updated_at,
        normalized.account_id, normalized.conversation_id, normalized.agent_run_id,
        normalized.terminal_session_id, normalized.sync_state);
      if (normalized.account_id) {
        db.prepare(`INSERT INTO agentsam_session_outbox (id, session_id, account_id, conversation_id, payload_json, state, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
          ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json, conversation_id=excluded.conversation_id, state='pending', updated_at=excluded.updated_at`
        ).run(`outbox_${normalized.id}`, normalized.id, normalized.account_id,
          normalized.conversation_id || normalized.id, JSON.stringify(sessionMetadata(normalized)), normalized.updated_at, normalized.updated_at);
      }
      if (serialized) db.prepare(`INSERT INTO agentsam_provider_continuations (session_id, provider, output_json, updated_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET provider=excluded.provider, output_json=excluded.output_json, updated_at=excluded.updated_at`
      ).run(normalized.id, normalized.provider_state.provider || '', serialized, normalized.updated_at);
      else if (!normalized.provider_state.has_compacted_input) db.prepare('DELETE FROM agentsam_provider_continuations WHERE session_id = ?').run(normalized.id);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  });
  return normalized;
}

export function createLocalSession(value = {}, options = {}) {
  return saveLocalSession(normalizeLocalSession({ ...value, id: value.id || createLocalSessionId(), created_at: now(), updated_at: now() }), options);
}

export function loadLocalSession(sessionId, options = {}) {
  const root = projectRoot({}, options);
  const dbPath = runtimeDatabasePath(root);
  if (fs.existsSync(dbPath)) {
    const row = withSessionDb(root, (db) => db.prepare(
      'SELECT state_json FROM agentsam_project_sessions WHERE id = ? AND project_root = ?'
    ).get(validateSessionId(sessionId), root));
    if (row) return normalizeLocalSession(JSON.parse(row.state_json));
  }
  // Read-only compatibility with older ~/.agentsam/sessions/*.json state.
  // Import only when the saved cwd belongs to the selected project; never
  // create new home-level session files or resume a different project's row.
  const filename = filenameFor(sessionId, options);
  if (!fs.existsSync(filename)) return null;
  const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (parsed?.schema_version !== LOCAL_SESSION_SCHEMA) throw new Error(`unsupported_local_session_schema:${parsed?.schema_version || 'missing'}`);
  if (projectRoot(parsed) !== root) return null;
  return saveLocalSession(parsed, { projectRoot: root });
}

export function updateLocalSession(sessionId, patch = {}, options = {}) {
  const current = loadLocalSession(sessionId, options);
  if (!current) throw new Error(`session_not_found:${sessionId}`);
  return saveLocalSession({ ...current, ...patch, id: current.id, created_at: current.created_at }, options);
}

export function listLocalSessions(options = {}) {
  const root = projectRoot({}, options);
  const dir = localSessionDirectory(options);
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith('asess_') || !entry.name.endsWith('.json')) continue;
      try { loadLocalSession(entry.name.slice(0, -5), { ...options, projectRoot: root }); }
      catch { /* legacy corrupt files remain untouched */ }
    }
  }
  if (!fs.existsSync(runtimeDatabasePath(root))) return [];
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? Math.min(options.limit, 100) : 20;
  return withSessionDb(root, (db) => db.prepare(
    'SELECT state_json FROM agentsam_project_sessions WHERE project_root = ? ORDER BY updated_at DESC LIMIT ?'
  ).all(root, limit).map((row) => normalizeLocalSession(JSON.parse(row.state_json))));
}

export function loadSessionContinuation(session) {
  if (!session?.provider_state?.has_compacted_input) return session?.provider_state || null;
  return withSessionDb(projectRoot(session), db => {
    const row = db.prepare('SELECT provider, output_json FROM agentsam_provider_continuations WHERE session_id = ?').get(validateSessionId(session.id));
    if (!row || row.provider !== session.provider_state.provider) throw new Error('provider_continuation_missing');
    return { ...session.provider_state, compacted_input: JSON.parse(row.output_json) };
  });
}


function sessionMetadata(session) {
  return {
    conversation_id:session.conversation_id || session.id,
    title:session.title, model_key:session.model_key, updated_at:session.updated_at,
    tokens_in:session.cumulative_usage?.input_tokens || 0,
    tokens_out:session.cumulative_usage?.output_tokens || 0,
  };
}

/** The existing project outbox is retained offline and scoped to its owner. */
export function listSessionOutbox(options = {}) {
  const root = projectRoot({}, options);
  if (!fs.existsSync(runtimeDatabasePath(root))) return [];
  return withSessionDb(root, db => options.accountId
    ? db.prepare("SELECT * FROM agentsam_session_outbox WHERE state='pending' AND account_id=? ORDER BY updated_at ASC LIMIT 100").all(options.accountId)
    : db.prepare("SELECT * FROM agentsam_session_outbox WHERE state='pending' ORDER BY updated_at ASC LIMIT 100").all());
}

async function sendHostedMetadata(payload, accountId, options) {
  const body=await studioRequest('/api/sdk/sessions',{
    ...options, method:'POST', authorityMode:'account', accountId,
    signal:AbortSignal.timeout(3000), body:payload,
  });
  if (!body?.session || body.session.account_id !== accountId || body.session.conversation_id!==payload.conversation_id) throw new Error('The account service did not acknowledge this session.');
  return body.session;
}

// The daemon owns the PTY identity; the account owns the durable terminal row.
export async function recordLocalSessionTerminal(session, options={}) {
  const env=options.env || process.env;
  const daemonId=clean(env.AGENTSAM_PTY_SESSION_ID);
  if (!session?.account_id || session.terminal_session_id || !/^pty_[a-z0-9-]{16,80}$/i.test(daemonId)) return session;
  const config=readMachineConfig(options.home,env);
  if (!config) return session;
  try {
    const token=fs.readFileSync(runtimeTokenPath(options.home,env),'utf8').trim();
    const response=await (options.daemonFetch || fetch)(new URL('/v1/pty/sessions/'+encodeURIComponent(daemonId),DEFAULT_DAEMON_ADDRESS),{
      headers:{'x-agentsamd-token':token},redirect:'error',signal:AbortSignal.timeout(2000),
    });
    if (!response.ok) return session;
    const payload=await response.json();
    const pty=payload.session || payload;
    if (pty.id!==daemonId || pty.state==='exited') return session;
    const receipt=await (options.studioRequest || studioRequest)('/api/agent/terminal/sessions/record',{
      home:options.home,env,method:'POST',authorityMode:'account',accountId:session.account_id,
      signal:AbortSignal.timeout(3000),
      body:{surface:'cli',connection_id:config.connectionId,daemon_session_id:daemonId,client_id:'cli',cwd:pty.cwd || session.cwd,shell:pty.shell},
    });
    if (receipt?.session?.account_id!==session.account_id || receipt.daemon_session_id!==daemonId || receipt.connection_id!==config.connectionId || !receipt.terminal_session_id) return session;
    return saveLocalSession({...session,terminal_session_id:receipt.terminal_session_id},options);
  } catch { return session; } // Offline: retry at the next lifecycle boundary, never fabricate a row.
}

/** Reconcile an exact outbox snapshot; never overwrite a newer local edit. */
export async function syncLocalSession(session, { env, accountId, transport, ...options } = {}) {
  const account=clean(accountId) || clean(session?.account_id);
  if (!account || account!==session.account_id) return { synced:false,reason:'This session has no matching signed-in account.',session };
  const root=projectRoot(session,options);
  const row=withSessionDb(root,db=>db.prepare("SELECT * FROM agentsam_session_outbox WHERE session_id=? AND account_id=? AND state='pending'").get(session.id,account));
  if (!row) return { synced:session.sync_state==='synced',session };
  const payload=JSON.parse(row.payload_json);
  try {
    const hosted=transport ? await transport(payload,account) : env?.DB
      ? await upsertHostedSession({env,accountId:account,conversationId:payload.conversation_id,title:payload.title,modelKey:payload.model_key,tokensIn:payload.tokens_in,tokensOut:payload.tokens_out,updatedAt:payload.updated_at})
      : await sendHostedMetadata(payload,account,{...options,env});
    if (!hosted || hosted.account_id!==account || hosted.conversation_id!==payload.conversation_id) throw new Error('The account service did not acknowledge this session.');
    const saved=withSessionDb(root,db=>{
      db.exec('BEGIN IMMEDIATE');
      try {
        const current=db.prepare("SELECT state_json FROM agentsam_project_sessions WHERE id=? AND account_id=?").get(session.id,account);
        const result=db.prepare("UPDATE agentsam_session_outbox SET state='synced',last_error=NULL,updated_at=? WHERE id=? AND account_id=? AND state='pending' AND payload_json=?").run(now(),row.id,account,row.payload_json);
        let value=current?JSON.parse(current.state_json):session;
        if (result.changes && current) {
          value=normalizeLocalSession({...value,conversation_id:hosted.conversation_id,sync_state:'synced'});
          db.prepare("UPDATE agentsam_project_sessions SET conversation_id=?,sync_state='synced',state_json=? WHERE id=? AND account_id=?").run(hosted.conversation_id,JSON.stringify(value),session.id,account);
        }
        db.exec('COMMIT');
        return value;
      } catch(error){db.exec('ROLLBACK');throw error;}
    });
    return {synced:saved.sync_state==='synced',hosted,session:saved};
  } catch(error) {
    withSessionDb(root,db=>db.prepare("UPDATE agentsam_session_outbox SET attempts=attempts+1,last_error=?,updated_at=? WHERE id=? AND account_id=? AND payload_json=? AND state='pending'").run(String(error.message||error).slice(0,500),now(),row.id,account,row.payload_json));
    return {synced:false,reason:String(error.message||error),session:loadLocalSession(session.id,{...options,projectRoot:root})||session};
  }
}

export async function flushLocalSessionOutbox(options={}) {
  if (!options.accountId) return [];
  const results=[];
  for (const row of listSessionOutbox(options)) {
    const session=loadLocalSession(row.session_id,options);
    if (session) results.push(await syncLocalSession(session,options));
    if (results.at(-1)?.synced===false) break; // offline/auth failures are retried on the next lifecycle boundary
  }
  return results;
}
