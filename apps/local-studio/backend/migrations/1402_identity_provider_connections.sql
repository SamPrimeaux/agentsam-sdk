-- agentsam-engine: d1
-- IAM-compatible identity provider connection references.
-- Secret material stays in the vault / user_oauth_tokens; this table stores refs only.
CREATE TABLE IF NOT EXISTS identity_provider_connections (
  id                  TEXT PRIMARY KEY NOT NULL,
  user_id             TEXT NOT NULL,
  provider            TEXT NOT NULL,
  granted_scopes_json TEXT NOT NULL DEFAULT '[]',
  credential_ref      TEXT NOT NULL,
  expires_at          INTEGER,
  refreshable         INTEGER NOT NULL DEFAULT 0 CHECK (refreshable IN (0, 1)),
  created_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (user_id, provider),
  FOREIGN KEY (user_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_identity_provider_connections_provider
  ON identity_provider_connections(provider, user_id);
