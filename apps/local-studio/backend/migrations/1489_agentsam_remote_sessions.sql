-- agentsam-engine: d1
-- 1489: Canonical Remote Control session registry.
--
-- One row per RC session UUID (minted and persisted by the client, registered
-- through the machine-credential report route). Account, instance and
-- connection are derived server-side from the presented machine credential,
-- never from caller-supplied tenant identifiers. A heartbeat refreshes
-- last_seen_at only; it never proves execution health.

CREATE TABLE IF NOT EXISTS agentsam_remote_sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'online' CHECK(state IN ('online','offline')),
  client TEXT NOT NULL DEFAULT 'agentsam-rc',
  client_version TEXT,
  device_name TEXT,
  started_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER NOT NULL DEFAULT (unixepoch()),
  ended_at INTEGER,
  close_reason TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY(account_id, instance_id, connection_id)
    REFERENCES terminal_connections(account_id, instance_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS agentsam_remote_sessions_account_connection_idx
  ON agentsam_remote_sessions(account_id, connection_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS agentsam_remote_sessions_account_state_idx
  ON agentsam_remote_sessions(account_id, state, last_seen_at DESC);
