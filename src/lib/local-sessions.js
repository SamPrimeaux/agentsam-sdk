import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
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

function homeDir(options = {}) {
  return path.resolve(clean(options.home) || clean(options.env?.HOME) || clean(options.env?.USERPROFILE) || os.homedir());
}
function writable(dir) { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; } }
function homeFallback(start, options) {
  const key = createHash('sha256').update(start).digest('hex').slice(0, 16);
  const home = homeDir(options);
  return path.join(fs.existsSync(home) ? fs.realpathSync(home) : home, '.agentsam', 'workspaces', key);
}
/**
 * Any-repo storage root: explicit root > .agentsam/config.json ancestor >
 * git toplevel > home-scoped workspace keyed by cwd hash. Non-git, empty,
 * and home contexts never get .agentsam/ written into the user's directory;
 * a read-only repo falls back to home storage.
 */
export function resolveSessionStorageRoot(value = {}, options = {}) {
  const explicit = clean(options.projectRoot) || clean(value.project_root);
  if (explicit && writable(path.resolve(explicit))) return fs.realpathSync(path.resolve(explicit));
  const start = path.resolve(clean(value.cwd) || clean(options.cwd) || process.cwd());
  let dir = start;
  for (let i = 0; i < 32; i += 1) {
    if (fs.existsSync(path.join(dir, '.agentsam', 'config.json'))) return writable(dir) ? fs.realpathSync(dir) : homeFallback(start, options);
    if (fs.existsSync(path.join(dir, '.git'))) return writable(dir) ? fs.realpathSync(dir) : homeFallback(start, options);
    const parent = path.dirname(dir);
    if (parent === dir || dir === homeDir(options)) break;
    dir = parent;
  }
  return homeFallback(start, options);
}
function projectRoot(value = {}, options = {}) {
  return resolveSessionStorageRoot(value, options);
}

function withSessionDb(root, fn) {
  const db = createLocalSqliteDatabaseSync(runtimeDatabasePath(root, { exactRoot: true }));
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

export function normalizeLocalSession(value = {}, options = {}) {
  const createdAt = clean(value.created_at) || now();
  const status = clean(value.status) || 'active';
  const updatedAt = clean(value.updated_at) || createdAt;
  const root = projectRoot(value, options);
  const dbPath = runtimeDatabasePath(root, { exactRoot: true });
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
  const normalized = normalizeLocalSession({ ...session, project_root: projectRoot(session, options), updated_at: now(), sync_state:session.account_id?'pending':'local_only' }, options);
  const compactedInput = session.provider_state?.compacted_input;
  const serialized = Array.isArray(compactedInput) ? JSON.stringify(compactedInput) : null;
  if (serialized && Buffer.byteLength(serialized) > 10 * 1024 * 1024) throw new Error('provider_continuation_too_large');
  if (serialized) normalized.provider_state.has_compacted_input = true;
  withSessionDb(normalized.project_root, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = db.prepare('SELECT account_id FROM agentsam_chat_sessions WHERE conversation_id=? OR json_extract(local_state_json, ?) = ?').get(normalized.conversation_id || normalized.id, '$.id', normalized.id);
      if (previous?.account_id && previous.account_id !== normalized.account_id) throw new Error('session_account_mismatch');
      const conversationId = normalized.conversation_id || normalized.id;
      const createdUnix = Math.floor(Date.parse(normalized.created_at) / 1000) || Math.floor(Date.now() / 1000);
      const updatedUnix = Math.floor(Date.parse(normalized.updated_at) / 1000) || createdUnix;
      db.prepare(`
        INSERT INTO agentsam_chat_sessions (conversation_id, account_id, title, created_at, updated_at,
          last_model_key, total_tokens_in, total_tokens_out, session_kind, state, sync_state, project_root, cwd, local_status, local_state_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'chat', 'active', ?, ?, ?, ?, ?)
        ON CONFLICT(conversation_id) DO UPDATE SET
          account_id = excluded.account_id, title = excluded.title, updated_at = excluded.updated_at,
          last_model_key = excluded.last_model_key, total_tokens_in = excluded.total_tokens_in,
          total_tokens_out = excluded.total_tokens_out, sync_state = excluded.sync_state,
          project_root = excluded.project_root, cwd = excluded.cwd,
          local_status = excluded.local_status, local_state_json = excluded.local_state_json
      `).run(conversationId, normalized.account_id, normalized.title, createdUnix, updatedUnix,
        normalized.model_key, normalized.cumulative_usage.input_tokens, normalized.cumulative_usage.output_tokens, normalized.sync_state, normalized.project_root, normalized.cwd,
        normalized.status, JSON.stringify(normalized));
      if (normalized.agent_run_id) {
        db.prepare(`
          INSERT INTO agentsam_agent_run (id, account_id, conversation_id, surface, mode, model_key, status,
            input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, cost_usd, sync_state)
          VALUES (?, ?, ?, 'cli', 'agent', ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            account_id = excluded.account_id, conversation_id = excluded.conversation_id,
            model_key = excluded.model_key, status = excluded.status,
            input_tokens = excluded.input_tokens, cached_input_tokens = excluded.cached_input_tokens,
            output_tokens = excluded.output_tokens, reasoning_tokens = excluded.reasoning_tokens,
            cost_usd = excluded.cost_usd, sync_state = excluded.sync_state,
            updated_at_unix = unixepoch()
        `).run(normalized.agent_run_id, normalized.account_id, conversationId, normalized.model_key,
          normalized.status === 'completed' ? 'completed' : 'running',
          normalized.cumulative_usage.input_tokens, normalized.cumulative_usage.cached_input_tokens,
          normalized.cumulative_usage.output_tokens, normalized.cumulative_usage.reasoning_tokens,
          normalized.total_cost_usd, normalized.sync_state);
      }
      if (normalized.terminal_session_id) {
        db.prepare(`
          INSERT INTO terminal_sessions (id, account_id, agent_run_id, conversation_id, cwd, sync_state)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            account_id = excluded.account_id, agent_run_id = excluded.agent_run_id,
            conversation_id = excluded.conversation_id, cwd = excluded.cwd,
            sync_state = excluded.sync_state, updated_at = unixepoch()
        `).run(normalized.terminal_session_id, normalized.account_id, normalized.agent_run_id,
          conversationId, normalized.cwd, normalized.sync_state);
      }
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
  return saveLocalSession(normalizeLocalSession({ ...value, id: value.id || createLocalSessionId(), created_at: now(), updated_at: now() }, options), options);
}

export function loadLocalSession(sessionId, options = {}) {
  const root = projectRoot({}, options);
  const dbPath = runtimeDatabasePath(root, { exactRoot: true });
  if (fs.existsSync(dbPath)) {
    const row = withSessionDb(root, (db) => db.prepare(
      'SELECT local_state_json AS state_json, state, account_id FROM agentsam_chat_sessions WHERE (conversation_id = ? OR json_extract(local_state_json, ?) = ?) AND project_root = ?'
    ).get(validateSessionId(sessionId), '$.id', validateSessionId(sessionId), root));
    if (row) return row.state === 'active' && row.state_json && (!Object.hasOwn(options,'accountId') || row.account_id===(clean(options.accountId)||null)) ? normalizeLocalSession(JSON.parse(row.state_json), options) : null;
  }
  if (options.strictLocal === true) return null;
  // Read-only compatibility with older ~/.agentsam/sessions/*.json state.
  // Import only when the saved cwd belongs to the selected project; never
  // create new home-level session files or resume a different project's row.
  const filename = filenameFor(sessionId, options);
  if (!fs.existsSync(filename)) return null;
  const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (parsed?.schema_version !== LOCAL_SESSION_SCHEMA) throw new Error(`unsupported_local_session_schema:${parsed?.schema_version || 'missing'}`);
  if (projectRoot(parsed, options) !== root || (Object.hasOwn(options,'accountId') && (clean(parsed.account_id)||null)!==(clean(options.accountId)||null))) return null;
  return saveLocalSession(parsed, { projectRoot: root });
}

/** Protocol-safe lookup: exact target workspace and explicit account scope.
 * Unlike legacy CLI resume this never imports a home-level JSON record. */
export function loadScopedLocalSession(sessionId, options = {}) {
  if (!options.cwd || !Object.hasOwn(options, 'accountId')) throw new TypeError('workspace and explicit account scope required');
  const cwd = fs.realpathSync(path.resolve(options.cwd));
  if (!fs.statSync(cwd).isDirectory()) throw new TypeError('session workspace directory required');
  const root = resolveSessionStorageRoot({ cwd }, { home: options.home, projectRoot: findCliProjectRoot(cwd) });
  if (options.projectRoot && path.resolve(options.projectRoot) !== root) return null;
  const accountId = clean(options.accountId) || null;
  const session = loadLocalSession(sessionId, { home: options.home, projectRoot: root, accountId, strictLocal: true });
  return session?.project_root === root && session.account_id === accountId ? session : null;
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
  if (!fs.existsSync(runtimeDatabasePath(root, { exactRoot: true }))) return [];
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? Math.min(options.limit, 100) : 20;
  return withSessionDb(root, (db) => {
    const scoped=Object.hasOwn(options,'accountId');
    return db.prepare(
      "SELECT local_state_json AS state_json FROM agentsam_chat_sessions WHERE project_root = ? AND local_state_json IS NOT NULL AND state='active'"+
      (scoped?" AND account_id IS ?":"")+" ORDER BY updated_at DESC LIMIT ?"
    ).all(...(scoped?[root,clean(options.accountId)||null,limit]:[root,limit])).map((row) => normalizeLocalSession(JSON.parse(row.state_json), options));
  });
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
  if (!fs.existsSync(runtimeDatabasePath(root, { exactRoot: true }))) return [];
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
  const config=readMachineConfig(options.home,env,options.connectionId?{connectionId:options.connectionId}:clean(env.IAM_CONNECTION_ID)?{connectionId:clean(env.IAM_CONNECTION_ID)}:undefined);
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
        const current=db.prepare("SELECT local_state_json AS state_json FROM agentsam_chat_sessions WHERE json_extract(local_state_json, ?) = ? AND account_id=?").get('$.id',session.id,account);
        const result=db.prepare("UPDATE agentsam_session_outbox SET state='synced',last_error=NULL,updated_at=? WHERE id=? AND account_id=? AND state='pending' AND payload_json=?").run(now(),row.id,account,row.payload_json);
        let value=current?JSON.parse(current.state_json):session;
        if (result.changes && current) {
          value=normalizeLocalSession({...value,conversation_id:hosted.conversation_id,sync_state:'synced'});
          db.prepare("UPDATE agentsam_chat_sessions SET conversation_id=?,sync_state='synced',local_state_json=? WHERE json_extract(local_state_json, ?) = ? AND account_id=?").run(hosted.conversation_id,JSON.stringify(value),'$.id',session.id,account);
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

/** Save locally, then auto-sync when authenticated. Never throws on sync. */
export async function saveLocalSessionAndSync(session, options = {}) {
  const saved = saveLocalSession(session, options);
  if (!saved.account_id && !options.accountId) return { session: saved, synced: false, reason: 'local_only' };
  return syncLocalSession(saved, options);
}

/** Carry PTY-minted terminal_session_id onto the session graph linkage. */
export function linkTerminalSession(session, terminalSessionId, options = {}) {
  return saveLocalSession({ ...session, terminal_session_id: clean(terminalSessionId) || null }, options);
}

// Hosted history is a metadata replica, not provider/transcript resumability.
// Pull is explicit, uses the signed-in account, and never invents a local cwd.
const replicaCount = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
export async function pullHostedSessionMetadata(options = {}) {
  const account = clean(options.accountId);
  if (!account) throw new Error('Sign in to AgentSam before pulling hosted sessions.');
  const since = options.since ?? 0;
  if (!Number.isSafeInteger(since) || since < 0) throw new TypeError('invalid_session_since');
  const root = projectRoot({}, options);
  const maxPages = Math.min(100, Math.max(1, Number.isSafeInteger(options.maxPages) ? options.maxPages : 20));
  let until = null, cursor = null, received = 0, applied = 0, conflicts = 0;
  for (let page=0; page<maxPages; page++) {
    const params = new URLSearchParams({state:'all',kind:'chat',sort:'oldest',since:String(since),limit:'100'});
    if (until !== null) params.set('until',String(until));
    if (cursor) { params.set('cursor_updated_at',String(cursor.updated_at)); params.set('cursor_id',cursor.id); }
    const response = await (options.studioRequest || studioRequest)('/api/sdk/sessions?'+params,{
      ...options, authorityMode:'session', accountId:account, signal:AbortSignal.timeout(5000),
    });
    if (response?.account_id!==account || !Array.isArray(response.sessions) || response.sessions.length>100 ||
        !Number.isSafeInteger(response.until) || response.until<since || (until!==null&&until!==response.until))
      throw new Error('Invalid hosted session page.');
    until=response.until;
    let previous=cursor;
    for (const row of response.sessions) {
      if (row?.account_id!==account || typeof row.conversation_id!=='string' || !row.conversation_id ||
          row.conversation_id.length>256 || typeof row.title!=='string' || row.title.length>160 ||
          !['active','archived','trashed'].includes(row.state) || row.session_kind!=='chat' ||
          !Number.isSafeInteger(row.created_at) || row.created_at<0 || !Number.isSafeInteger(row.updated_at) ||
          row.updated_at<since || row.updated_at>until ||
          (previous&&(row.updated_at<previous.updated_at||(row.updated_at===previous.updated_at&&row.conversation_id<=previous.id))))
        throw new Error('Invalid or cross-account hosted session row.');
      previous={updated_at:row.updated_at,id:row.conversation_id};
    }
    const next=response.next_cursor;
    if(next&&(!response.sessions.length||next.updated_at!==previous.updated_at||next.id!==previous.id)) throw new Error('Invalid hosted session cursor.');
    withSessionDb(root, db=>{
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const row of response.sessions) {
          const existing=db.prepare('SELECT account_id, sync_state, updated_at FROM agentsam_chat_sessions WHERE conversation_id=?').get(row.conversation_id);
          const pending=db.prepare("SELECT 1 FROM agentsam_session_outbox WHERE account_id=? AND conversation_id=? AND state='pending' LIMIT 1").get(account,row.conversation_id);
          if (pending || (existing&&(existing.account_id!==account||existing.sync_state==='pending'||existing.updated_at>row.updated_at))) { conflicts++; continue; }
          const parent=row.parent_conversation_id && db.prepare('SELECT 1 FROM agentsam_chat_sessions WHERE conversation_id=? AND account_id=?').get(row.parent_conversation_id,account) ? row.parent_conversation_id : null;
          db.prepare(`INSERT INTO agentsam_chat_sessions (conversation_id,account_id,title,created_at,updated_at,project_id,is_starred,
            message_count,artifact_count,last_model_key,last_turn_status,last_turn_at,total_tokens_in,total_tokens_out,
            state_changed_at,state,session_kind,parent_conversation_id,expires_at,sync_state)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'synced')
            ON CONFLICT(conversation_id) DO UPDATE SET title=excluded.title, updated_at=excluded.updated_at,
            project_id=excluded.project_id,is_starred=excluded.is_starred,message_count=excluded.message_count,
            artifact_count=excluded.artifact_count,last_model_key=excluded.last_model_key,last_turn_status=excluded.last_turn_status,
            last_turn_at=excluded.last_turn_at,total_tokens_in=excluded.total_tokens_in,total_tokens_out=excluded.total_tokens_out,
            state_changed_at=excluded.state_changed_at,state=excluded.state,session_kind=excluded.session_kind,
            parent_conversation_id=excluded.parent_conversation_id,expires_at=excluded.expires_at,sync_state='synced',
            local_state_json=CASE WHEN local_state_json IS NULL THEN NULL ELSE json_set(local_state_json,
              '$.title',excluded.title,'$.model_key',excluded.last_model_key,'$.conversation_id',excluded.conversation_id,'$.sync_state','synced') END
            WHERE account_id=excluded.account_id AND updated_at<=excluded.updated_at`)
            .run(row.conversation_id,account,row.title,row.created_at,row.updated_at,row.project_id??null,row.is_starred?1:0,
            replicaCount(row.message_count),replicaCount(row.artifact_count),row.last_model_key??null,row.last_turn_status??null,
            row.last_turn_at??null,replicaCount(row.total_tokens_in),replicaCount(row.total_tokens_out),
            replicaCount(row.state_changed_at),row.state,row.session_kind,parent,row.expires_at??null);
          applied++;
        }
        db.exec('COMMIT');
      } catch(error) { db.exec('ROLLBACK'); throw error; }
    });
    received+=response.sessions.length;
    if (!next) return {complete:true,received,applied,conflicts,nextSince:conflicts?since:until};
    cursor=next;
  }
  return {complete:false,received,applied,conflicts,nextSince:since};
}
export function listCachedHostedSessions(options={}) {
  const account=clean(options.accountId);
  if (!account) throw new Error('An account is required.');
  const root=projectRoot({},options);
  if (!fs.existsSync(runtimeDatabasePath(root, { exactRoot: true }))) return [];
  return withSessionDb(root,db=>db.prepare(`SELECT conversation_id,account_id,title,updated_at,state,last_model_key,
    CASE WHEN local_state_json IS NOT NULL AND state='active' THEN 1 ELSE 0 END AS locally_resumable
    FROM agentsam_chat_sessions WHERE account_id=? AND sync_state='synced'
    ORDER BY updated_at DESC,conversation_id DESC LIMIT ?`).all(account,Math.min(100,Math.max(1,options.limit||50))));
}
