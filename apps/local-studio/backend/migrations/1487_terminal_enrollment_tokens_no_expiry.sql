-- Pairing codes no longer carry a built-in time limit. A code stays valid until it
-- is redeemed (single use), superseded by re-issuing/rotating for the same
-- connection, or revoked. expires_at is now NULL for "no expiry"; a non-NULL value
-- is still honored if an operator sets one explicitly.
CREATE TABLE terminal_enrollment_tokens_new (
  id TEXT PRIMARY KEY DEFAULT ('tenr_' || lower(hex(randomblob(8)))),
  token_hash TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  created_by_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  expires_at INTEGER,
  consumed_at INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY(account_id,instance_id,connection_id) REFERENCES terminal_connections(account_id,instance_id,id) ON DELETE CASCADE
);
INSERT INTO terminal_enrollment_tokens_new(id,token_hash,account_id,instance_id,connection_id,created_by_account_id,expires_at,consumed_at,metadata_json,created_at)
  SELECT id,token_hash,account_id,instance_id,connection_id,created_by_account_id,expires_at,consumed_at,metadata_json,created_at FROM terminal_enrollment_tokens;
DROP TABLE terminal_enrollment_tokens;
ALTER TABLE terminal_enrollment_tokens_new RENAME TO terminal_enrollment_tokens;
CREATE INDEX idx_terminal_enrollment_tokens_account ON terminal_enrollment_tokens(account_id, consumed_at, expires_at);
CREATE INDEX idx_terminal_enrollment_tokens_expiry ON terminal_enrollment_tokens(consumed_at, expires_at);
CREATE INDEX terminal_enrollment_tokens_account_connection_idx ON terminal_enrollment_tokens(account_id,connection_id,consumed_at,expires_at);
CREATE TRIGGER terminal_enrollment_tokens_json_insert
BEFORE INSERT ON terminal_enrollment_tokens
WHEN NOT json_valid(NEW.metadata_json)
BEGIN SELECT RAISE(ABORT,'terminal_enrollment_tokens_metadata_json_invalid'); END;
CREATE TRIGGER terminal_enrollment_tokens_json_update
BEFORE UPDATE OF metadata_json ON terminal_enrollment_tokens
WHEN NOT json_valid(NEW.metadata_json)
BEGIN SELECT RAISE(ABORT,'terminal_enrollment_tokens_metadata_json_invalid'); END;
