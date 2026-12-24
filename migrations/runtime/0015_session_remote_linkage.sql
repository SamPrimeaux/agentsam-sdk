-- Local SQLite mirrors the remote D1 spine: same table names, aligned
-- column subsets, plus sync_state. Remote D1 stays truth
-- (agentsam_chat_sessions / agentsam_agent_run / terminal_sessions);
-- local rows are the offline mirror. agentsam_session_outbox is the one
-- local-only table: the protected retry queue toward remote, no twin.
-- The bespoke agentsam_project_sessions table is retired: its rows move
-- into the agentsam_chat_sessions mirror and the table is dropped.
CREATE TABLE IF NOT EXISTS agentsam_chat_sessions (
  conversation_id TEXT PRIMARY KEY,
  account_id TEXT,
  title TEXT NOT NULL DEFAULT 'Agent Sam session',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  project_id TEXT,
  message_count INTEGER NOT NULL DEFAULT 1,
  last_model_key TEXT,
  last_turn_status TEXT,
  last_turn_at INTEGER,
  session_kind TEXT NOT NULL DEFAULT 'chat',
  parent_conversation_id TEXT REFERENCES agentsam_chat_sessions(conversation_id) ON DELETE SET NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived','trashed')),
  sync_state TEXT NOT NULL DEFAULT 'local_only' CHECK (sync_state IN ('local_only','pending','synced','failed')),
  project_root TEXT,
  cwd TEXT,
  local_status TEXT,
  local_state_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_agentsam_chat_sessions_project_updated
  ON agentsam_chat_sessions(project_root, updated_at DESC);
CREATE TABLE IF NOT EXISTS terminal_sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  instance_id TEXT,
  connection_id TEXT,
  client_id TEXT,
  agent_run_id TEXT REFERENCES agentsam_agent_run(id) ON DELETE SET NULL,
  conversation_id TEXT,
  daemon_implementation TEXT
    CHECK (daemon_implementation IS NULL OR daemon_implementation IN ('go','rust','python','execos','provider','node','swift')),
  spawn_level TEXT NOT NULL DEFAULT 'host'
    CHECK (spawn_level IN ('host','docker','apple','cloudflare','vm','sandbox')),
  pty_slot TEXT NOT NULL DEFAULT 'primary',
  daemon_session_id TEXT,
  pid INTEGER,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','detached','idle','closed','expired','error')),
  shell TEXT,
  cwd TEXT,
  cols INTEGER NOT NULL DEFAULT 220 CHECK (cols > 0),
  rows INTEGER NOT NULL DEFAULT 50 CHECK (rows > 0),
  expires_at INTEGER,
  exit_code INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_attached_at INTEGER,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  closed_at INTEGER,
  close_reason TEXT,
  sync_state TEXT NOT NULL DEFAULT 'local_only' CHECK (sync_state IN ('local_only','pending','synced','failed'))
);
CREATE INDEX IF NOT EXISTS idx_terminal_sessions_conversation
  ON terminal_sessions(conversation_id, updated_at DESC);
ALTER TABLE agentsam_agent_run ADD COLUMN sync_state TEXT NOT NULL DEFAULT 'local_only'
  CHECK (sync_state IN ('local_only','pending','synced','failed'));
ALTER TABLE agentsam_agent_run ADD COLUMN spawn_role TEXT NOT NULL DEFAULT 'main'
  CHECK (spawn_role IN ('main','subagent','helper'));
ALTER TABLE agentsam_agent_run ADD COLUMN spawn_depth INTEGER NOT NULL DEFAULT 0 CHECK (spawn_depth >= 0);
CREATE TABLE IF NOT EXISTS agentsam_session_outbox (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  account_id TEXT,
  conversation_id TEXT,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','synced','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agentsam_session_outbox_state_idx
  ON agentsam_session_outbox(state, updated_at);
INSERT OR IGNORE INTO agentsam_chat_sessions
  (conversation_id, title, created_at, updated_at, session_kind, state, sync_state, project_root, cwd, local_status, local_state_json)
SELECT id, title,
  CAST(strftime('%s', created_at) AS INTEGER),
  CAST(strftime('%s', updated_at) AS INTEGER),
  'cli', 'active', 'local_only', project_root, cwd, status, state_json
FROM agentsam_project_sessions;
CREATE TABLE IF NOT EXISTS agentsam_provider_continuations_v2 (
  session_id TEXT PRIMARY KEY REFERENCES agentsam_chat_sessions(conversation_id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  output_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO agentsam_provider_continuations_v2 (session_id, provider, output_json, updated_at)
SELECT session_id, provider, output_json, updated_at FROM agentsam_provider_continuations;
DROP TABLE agentsam_provider_continuations;
ALTER TABLE agentsam_provider_continuations_v2 RENAME TO agentsam_provider_continuations;
DROP TABLE agentsam_project_sessions;
