-- agentsam-engine: d1
-- AgentSam is a first-party platform service, not a third-party BYOK provider.
-- Account ownership, actor identity, subject binding and scopes are stored in
-- agentsam_api_credentials; user_secrets remains reserved for provider secrets.

CREATE TABLE IF NOT EXISTS agentsam_api_credentials (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  credential_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  label TEXT NOT NULL,
  authority_type TEXT NOT NULL DEFAULT 'service'
    CHECK (authority_type IN ('delegated','service')),
  client_type TEXT NOT NULL DEFAULT 'ci'
    CHECK (client_type IN ('cli','ci','agent','integration')),
  subject_type TEXT NOT NULL
    CHECK (subject_type IN ('account','repo','instance','connection')),
  subject_id TEXT NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  max_files INTEGER,
  max_embed_chars INTEGER,
  allowed_embedding_profiles_json TEXT,
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at_unix INTEGER,
  revoked_at_unix INTEGER,
  last_used_at_unix INTEGER,
  minted_by TEXT,
  rotated_from TEXT REFERENCES agentsam_api_credentials(id)
);

CREATE INDEX IF NOT EXISTS idx_agentsam_api_credentials_account_created
  ON agentsam_api_credentials(account_id, created_at_unix DESC);

CREATE INDEX IF NOT EXISTS idx_agentsam_api_credentials_subject
  ON agentsam_api_credentials(account_id, subject_type, subject_id);

CREATE TABLE IF NOT EXISTS agentsam_service_registry (
  service_name TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0
);

INSERT INTO agentsam_service_registry (
  service_name, label, kind, metadata_json, updated_at
) VALUES (
  'agentsam',
  'AgentSam',
  'platform',
  json_object(
    'service_role', 'first_party_platform',
    'credential_kind', 'agentsam_api_credential',
    'credential_storage', 'agentsam_api_credentials',
    'credential_prefixes', json_array('aak_', 'brk_'),
    'account_key_environment', 'AGENTSAM_API_KEY',
    'service_key_environment', 'AGENTSAM_BRIDGE_KEY',
    'authority_types', json_array('delegated', 'service'),
    'subject_types', json_array('account', 'repo', 'instance', 'connection'),
    'secret_storage', json('false'),
    'terminal_connection_credentials', 'terminal_connection_credentials',
    'managed_by', 'agentsam'
  ),
  unixepoch()
)
ON CONFLICT(service_name) DO UPDATE SET
  label = excluded.label,
  kind = 'platform',
  metadata_json = json_patch(
    CASE WHEN json_valid(agentsam_service_registry.metadata_json) THEN agentsam_service_registry.metadata_json ELSE '{}' END,
    excluded.metadata_json
  ),
  updated_at = unixepoch();

-- Keep the old company/provider service name readable for existing records,
-- but make AgentSam the canonical first-party service identifier.
UPDATE agentsam_service_registry
   SET metadata_json = json_patch(
         CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
         json_object('canonical_service_name', 'agentsam', 'legacy_alias', json('true'))
       ),
       updated_at = unixepoch()
 WHERE service_name = 'inneranimalmedia';
