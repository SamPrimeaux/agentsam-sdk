-- A paired controller is a live authenticated session with scoped access to one host.
-- Session IDs are bearer secrets; retain only domain-separated hashes.
CREATE TABLE IF NOT EXISTS agentsam_controller_grants (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  controller_hash TEXT NOT NULL,
  issuer_hash TEXT NOT NULL,
  device_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  UNIQUE(account_id, connection_id, controller_hash)
);
CREATE INDEX IF NOT EXISTS idx_controller_grants_session
  ON agentsam_controller_grants(account_id, controller_hash, revoked_at);
-- Limit code guesses per signed-in session and account; never retain the code.
CREATE TABLE IF NOT EXISTS agentsam_controller_attempts (
  account_id TEXT NOT NULL,
  controller_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  PRIMARY KEY(account_id,controller_hash)
);
