-- Local session mirror gains hosted-graph linkage + protected outbox.
-- Remote truth lives in D1 agentsam_chat_sessions / terminal_sessions;
-- local rows are a disposable mirror, outbox rows survive cache clears.
ALTER TABLE agentsam_project_sessions ADD COLUMN account_id TEXT;
ALTER TABLE agentsam_project_sessions ADD COLUMN conversation_id TEXT;
ALTER TABLE agentsam_project_sessions ADD COLUMN agent_run_id TEXT;
ALTER TABLE agentsam_project_sessions ADD COLUMN terminal_session_id TEXT;
ALTER TABLE agentsam_project_sessions ADD COLUMN sync_state TEXT NOT NULL DEFAULT 'local_only';
CREATE TABLE IF NOT EXISTS agentsam_session_outbox (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  account_id TEXT,
  conversation_id TEXT,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','synced','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agentsam_session_outbox_state_idx
  ON agentsam_session_outbox(state, updated_at);
