-- agentsam-engine: d1
-- Targets D1 auth tables (auth_event_log, auth_sessions) created by the root migrations/d1 chain — Postgres appliers skip it.
--
-- Identity auth observability: account-owned sessions, correlated auth flows,
-- first-class client/device metadata, and verifiable native handoff lifecycle.
-- Historical tenant identifiers are preserved as legacy_tenant_id; they are not
-- account IDs and must never be silently reinterpreted as such.

ALTER TABLE auth_event_log RENAME COLUMN tenant_id TO legacy_tenant_id;
ALTER TABLE auth_event_log ADD COLUMN account_id TEXT;
ALTER TABLE auth_event_log ADD COLUMN flow_id TEXT;
ALTER TABLE auth_event_log ADD COLUMN session_id TEXT;
ALTER TABLE auth_event_log ADD COLUMN stage TEXT;
ALTER TABLE auth_event_log ADD COLUMN reason_code TEXT;
ALTER TABLE auth_event_log ADD COLUMN app_id TEXT;
ALTER TABLE auth_event_log ADD COLUMN client_id TEXT;
ALTER TABLE auth_event_log ADD COLUMN client_type TEXT;
ALTER TABLE auth_event_log ADD COLUMN device_id_hash TEXT;
ALTER TABLE auth_event_log ADD COLUMN device_name TEXT;
ALTER TABLE auth_event_log ADD COLUMN platform TEXT;
ALTER TABLE auth_event_log ADD COLUMN os_version TEXT;
ALTER TABLE auth_event_log ADD COLUMN app_version TEXT;
ALTER TABLE auth_event_log ADD COLUMN sdk_version TEXT;
ALTER TABLE auth_event_log ADD COLUMN auth_method TEXT;
ALTER TABLE auth_event_log ADD COLUMN duration_ms INTEGER;
ALTER TABLE auth_event_log ADD COLUMN request_id TEXT;

-- auth_users.default_account_id is the account SSOT. Never backfill account_id
-- from legacy_tenant_id: historical tenant_* values are not account identifiers.
UPDATE auth_event_log
SET account_id = (
  SELECT COALESCE(NULLIF(u.default_account_id, ''), u.id)
  FROM auth_users u
  WHERE u.id = auth_event_log.user_id
)
WHERE account_id IS NULL AND user_id IS NOT NULL;

ALTER TABLE auth_sessions ADD COLUMN account_id TEXT;
ALTER TABLE auth_sessions ADD COLUMN auth_flow_id TEXT;
ALTER TABLE auth_sessions ADD COLUMN app_id TEXT;
ALTER TABLE auth_sessions ADD COLUMN client_id TEXT;
ALTER TABLE auth_sessions ADD COLUMN device_id_hash TEXT;
ALTER TABLE auth_sessions ADD COLUMN device_name TEXT;
ALTER TABLE auth_sessions ADD COLUMN platform TEXT;
ALTER TABLE auth_sessions ADD COLUMN os_version TEXT;
ALTER TABLE auth_sessions ADD COLUMN app_version TEXT;
ALTER TABLE auth_sessions ADD COLUMN sdk_version TEXT;
ALTER TABLE auth_sessions ADD COLUMN auth_method TEXT;
ALTER TABLE auth_sessions ADD COLUMN verified_at INTEGER;

UPDATE auth_sessions
SET account_id = (
  SELECT COALESCE(NULLIF(u.default_account_id, ''), u.id)
  FROM auth_users u
  WHERE u.id = auth_sessions.user_id
)
WHERE account_id IS NULL AND user_id IS NOT NULL;

ALTER TABLE identity_oauth_states ADD COLUMN flow_id TEXT;
ALTER TABLE identity_oauth_states ADD COLUMN client_id TEXT;
ALTER TABLE identity_oauth_states ADD COLUMN device_id_hash TEXT;
ALTER TABLE identity_oauth_states ADD COLUMN device_name TEXT;
ALTER TABLE identity_oauth_states ADD COLUMN platform TEXT;
ALTER TABLE identity_oauth_states ADD COLUMN os_version TEXT;
ALTER TABLE identity_oauth_states ADD COLUMN app_version TEXT;
ALTER TABLE identity_oauth_states ADD COLUMN sdk_version TEXT;
ALTER TABLE identity_oauth_states ADD COLUMN auth_method TEXT;

ALTER TABLE identity_native_handoffs ADD COLUMN flow_id TEXT;

CREATE INDEX IF NOT EXISTS idx_auth_event_log_account_created
  ON auth_event_log(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_event_log_flow_created
  ON auth_event_log(flow_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_auth_event_log_session_created
  ON auth_event_log(session_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_account_expires
  ON auth_sessions(account_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_device
  ON auth_sessions(device_id_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_identity_oauth_states_flow
  ON identity_oauth_states(flow_id);
CREATE INDEX IF NOT EXISTS idx_identity_native_handoffs_flow
  ON identity_native_handoffs(flow_id);
