-- AgentSam Vault key authority. Raw key material is never persisted.
CREATE TABLE IF NOT EXISTS vault_keys (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  custody_mode TEXT NOT NULL CHECK (custody_mode IN ('provider_managed','byok','hyok','xks','hsm')),
  provider TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','active','revoked','retired')),
  active_version INTEGER NOT NULL DEFAULT 1,
  policy_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  retired_at TEXT,
  UNIQUE(account_id, name)
);

CREATE TABLE IF NOT EXISTS vault_key_versions (
  id TEXT PRIMARY KEY,
  key_id TEXT NOT NULL REFERENCES vault_keys(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','retired')),
  wrapped_material TEXT,
  external_ref TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  retired_at TEXT,
  UNIQUE(key_id, version),
  CHECK (wrapped_material IS NOT NULL OR external_ref IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS vault_key_audit_events (
  id TEXT PRIMARY KEY,
  key_id TEXT NOT NULL REFERENCES vault_keys(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  event_type TEXT NOT NULL,
  custody_mode TEXT,
  version INTEGER,
  created_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS vault_keys_account_state_idx ON vault_keys(account_id, state, updated_at);
CREATE INDEX IF NOT EXISTS vault_key_versions_key_idx ON vault_key_versions(key_id, version);
CREATE INDEX IF NOT EXISTS vault_key_audit_account_idx ON vault_key_audit_events(account_id, created_at);
