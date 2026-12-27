-- WebAuthn passkeys per account. Public verification material only.
-- Used for step-up: a high/critical approval needs a fresh user-verified
-- assertion bound to that one action (backend/worker/passkeys.js).
CREATE TABLE IF NOT EXISTS account_passkeys (
  id TEXT PRIMARY KEY DEFAULT ('pky_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(transports_json)),
  label TEXT NOT NULL DEFAULT 'Passkey',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_account_passkeys_account ON account_passkeys(account_id);
