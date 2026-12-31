-- agentsam-engine: d1
-- Read-only access-path improvements for measured production hot queries.
-- No data changes, permission changes, unique constraint changes, or new tables.
-- Revert using the matching migrations-rollback script if write cost regresses.

CREATE INDEX IF NOT EXISTS idx_oauth_refresh_family_revoked
  ON oauth_refresh_tokens(family_id, revoked_at_unix, id);
CREATE INDEX IF NOT EXISTS idx_oauth_access_refresh_revoked
  ON oauth_access_tokens(refresh_token_id, revoked_at_unix);

CREATE INDEX IF NOT EXISTS idx_agentsam_error_log_unresolved_created
  ON agentsam_error_log(created_at, account_id, error_type, id)
  WHERE COALESCE(resolved, 0) = 0
    AND NOT (source = 'agentsam_tool_call_log' AND error_type = 'db_write_failure');
CREATE INDEX IF NOT EXISTS idx_agentsam_error_log_tool_execution_retention
  ON agentsam_error_log(created_at)
  WHERE error_type = 'tool_execution';
CREATE INDEX IF NOT EXISTS idx_agentsam_error_log_deploy_gate_retention
  ON agentsam_error_log(created_at)
  WHERE error_code = 'deploy_trail_gate';

CREATE INDEX IF NOT EXISTS idx_security_findings_open_tenant
  ON security_findings(tenant_id)
  WHERE status = 'open' AND tenant_id IS NOT NULL AND trim(tenant_id) != '';
CREATE INDEX IF NOT EXISTS idx_secret_audit_tenant_created
  ON secret_audit_log(tenant_id, created_at);

CREATE INDEX IF NOT EXISTS idx_agentsam_tools_active_plugin_account
  ON agentsam_tools(plugin_key, account_id, connector_priority, sort_priority, tool_name)
  WHERE is_active = 1;
CREATE INDEX IF NOT EXISTS idx_github_webhook_app_hook_received
  ON agentsam_webhook_events(
    CASE WHEN json_valid(metadata_json) THEN CAST(json_extract(metadata_json, '$.app_id') AS TEXT) END,
    CASE WHEN json_valid(metadata_json) THEN CAST(json_extract(metadata_json, '$.hook_id') AS TEXT) END,
    received_at_unix DESC, account_id
  )
  WHERE provider = 'github' AND signature_valid = 1 AND json_valid(metadata_json) = 1;
