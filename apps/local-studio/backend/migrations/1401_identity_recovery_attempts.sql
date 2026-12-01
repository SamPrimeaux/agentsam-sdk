-- agentsam-engine: d1
-- Durable password recovery for the hosted IAM-compatible identity store.
-- Existing production DBs already contain this table; IF NOT EXISTS preserves it.
CREATE TABLE IF NOT EXISTS identity_recovery_attempts (
  id            TEXT PRIMARY KEY,
  user_id       TEXT,
  email         TEXT NOT NULL,
  channel       TEXT NOT NULL,
  purpose       TEXT NOT NULL,
  code_hash     TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  expires_at    INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_identity_recovery_attempts_lookup
  ON identity_recovery_attempts(lower(email), channel, purpose, status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_identity_recovery_attempts_one_pending
  ON identity_recovery_attempts(lower(email), channel, purpose)
  WHERE status = 'pending';
