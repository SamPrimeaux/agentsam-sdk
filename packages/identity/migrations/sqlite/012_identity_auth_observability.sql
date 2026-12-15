-- Identity auth observability: first-class account, flow, session, client and device fields.
ALTER TABLE identity_sessions ADD COLUMN account_id TEXT;
ALTER TABLE identity_sessions ADD COLUMN auth_flow_id TEXT;
ALTER TABLE identity_sessions ADD COLUMN app_id TEXT;
ALTER TABLE identity_sessions ADD COLUMN client_id TEXT;
ALTER TABLE identity_sessions ADD COLUMN device_id_hash TEXT;
ALTER TABLE identity_sessions ADD COLUMN device_name TEXT;
ALTER TABLE identity_sessions ADD COLUMN platform TEXT;
ALTER TABLE identity_sessions ADD COLUMN os_version TEXT;
ALTER TABLE identity_sessions ADD COLUMN app_version TEXT;
ALTER TABLE identity_sessions ADD COLUMN sdk_version TEXT;
ALTER TABLE identity_sessions ADD COLUMN auth_method TEXT;
ALTER TABLE identity_sessions ADD COLUMN verified_at INTEGER;
UPDATE identity_sessions SET account_id = user_id WHERE account_id IS NULL;

ALTER TABLE identity_auth_events ADD COLUMN account_id TEXT;
ALTER TABLE identity_auth_events ADD COLUMN flow_id TEXT;
ALTER TABLE identity_auth_events ADD COLUMN session_id TEXT;
ALTER TABLE identity_auth_events ADD COLUMN stage TEXT;
ALTER TABLE identity_auth_events ADD COLUMN reason_code TEXT;
ALTER TABLE identity_auth_events ADD COLUMN app_id TEXT;
ALTER TABLE identity_auth_events ADD COLUMN client_id TEXT;
ALTER TABLE identity_auth_events ADD COLUMN client_type TEXT;
ALTER TABLE identity_auth_events ADD COLUMN device_id_hash TEXT;
ALTER TABLE identity_auth_events ADD COLUMN device_name TEXT;
ALTER TABLE identity_auth_events ADD COLUMN platform TEXT;
ALTER TABLE identity_auth_events ADD COLUMN os_version TEXT;
ALTER TABLE identity_auth_events ADD COLUMN app_version TEXT;
ALTER TABLE identity_auth_events ADD COLUMN sdk_version TEXT;
ALTER TABLE identity_auth_events ADD COLUMN auth_method TEXT;
ALTER TABLE identity_auth_events ADD COLUMN duration_ms INTEGER;
ALTER TABLE identity_auth_events ADD COLUMN request_id TEXT;
UPDATE identity_auth_events SET account_id = user_id WHERE account_id IS NULL;

ALTER TABLE identity_oauth_transactions ADD COLUMN flow_id TEXT;
ALTER TABLE identity_oauth_transactions ADD COLUMN client_id TEXT;
ALTER TABLE identity_oauth_transactions ADD COLUMN device_id_hash TEXT;
ALTER TABLE identity_oauth_transactions ADD COLUMN device_name TEXT;
ALTER TABLE identity_oauth_transactions ADD COLUMN platform TEXT;
ALTER TABLE identity_oauth_transactions ADD COLUMN os_version TEXT;
ALTER TABLE identity_oauth_transactions ADD COLUMN app_version TEXT;
ALTER TABLE identity_oauth_transactions ADD COLUMN sdk_version TEXT;
ALTER TABLE identity_oauth_transactions ADD COLUMN auth_method TEXT;

ALTER TABLE identity_native_handoffs ADD COLUMN flow_id TEXT;

CREATE INDEX IF NOT EXISTS idx_identity_sessions_account_expires
  ON identity_sessions(account_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_identity_sessions_device
  ON identity_sessions(device_id_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_identity_auth_events_account_created
  ON identity_auth_events(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_identity_auth_events_flow_created
  ON identity_auth_events(flow_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_identity_auth_events_session_created
  ON identity_auth_events(session_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_identity_oauth_transactions_flow
  ON identity_oauth_transactions(flow_id);
CREATE INDEX IF NOT EXISTS idx_identity_native_handoffs_flow
  ON identity_native_handoffs(flow_id);
UPDATE identity_schema_meta SET value = '4' WHERE key = 'schema_version';
