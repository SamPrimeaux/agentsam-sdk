-- agentsam-engine: d1
-- 1462: Check in the account-owned terminal execution tables whose live D1
-- definitions predate checked-in migrations (see 1405 header). Ports the
-- exact live DDL with IF NOT EXISTS so deployed databases are untouched.
-- terminal_jobs is written by terminal.execute and read by terminal output;
-- terminal_sessions and terminal_port_forwards back the PTY attach and
-- dev-server preview lifecycle in terminal-sessions.js /
-- terminal-port-forwards.js. No seed data: rows are created at runtime.

CREATE TABLE IF NOT EXISTS terminal_sessions (
  id TEXT PRIMARY KEY DEFAULT ('term_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  client_id TEXT,
  pty_slot TEXT NOT NULL DEFAULT 'primary',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active','idle','closed','expired','error')),
  shell TEXT NOT NULL,
  cwd TEXT,
  cols INTEGER NOT NULL DEFAULT 220 CHECK(cols > 0),
  rows INTEGER NOT NULL DEFAULT 50 CHECK(rows > 0),
  auth_token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_attached_at INTEGER,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  closed_at INTEGER,
  close_reason TEXT
    CHECK(close_reason IS NULL OR close_reason IN (
      'user_closed','daemon_restarted','process_exited','connection_lost','expired','error'
    )),
  FOREIGN KEY(account_id,instance_id,connection_id)
    REFERENCES terminal_connections(account_id,instance_id,id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS terminal_port_forwards (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  instance_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  session_id TEXT REFERENCES terminal_sessions(id) ON DELETE SET NULL,
  local_host TEXT NOT NULL DEFAULT 'localhost',
  local_port INTEGER NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'http',
  visibility TEXT NOT NULL DEFAULT 'account' CHECK(visibility IN ('localhost','account','share','public')),
  public_url TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','stopped','expired')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at INTEGER,
  last_seen_at INTEGER,
  FOREIGN KEY(account_id,instance_id,connection_id) REFERENCES terminal_connections(account_id,instance_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS terminal_jobs (
  id TEXT PRIMARY KEY DEFAULT ('tjob_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  session_id TEXT REFERENCES terminal_sessions(id) ON DELETE SET NULL,
  source_run_id TEXT,
  tool_call_id TEXT,
  runtime_run_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK(status IN ('queued','running','awaiting_input','completed','failed','cancelled','expired')),
  cwd TEXT,
  timeout_ms INTEGER,
  exit_code INTEGER,
  failure_code TEXT,
  log_ref TEXT,
  output_artifact_ref TEXT,
  artifact_refs_json TEXT NOT NULL DEFAULT '[]',
  idempotency_key TEXT,
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 1 CHECK(max_attempts >= 1),
  cancel_requested_at INTEGER,
  cancel_reason TEXT,
  last_observed_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  started_at INTEGER,
  finished_at INTEGER,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  awaiting_input_reason TEXT,
  FOREIGN KEY(account_id, instance_id, connection_id)
    REFERENCES terminal_connections(account_id, instance_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS terminal_sessions_account_connection_idx
  ON terminal_sessions(account_id,connection_id,status,expires_at);
CREATE INDEX IF NOT EXISTS terminal_port_forwards_account_connection_idx
  ON terminal_port_forwards(account_id,connection_id,status,expires_at);
CREATE INDEX IF NOT EXISTS terminal_jobs_account_connection_idx
  ON terminal_jobs(account_id,connection_id,status,created_at);
