-- agentsam-engine: d1
-- Optional operator-controlled rollback of index-only migration.
DROP INDEX IF EXISTS idx_oauth_refresh_family_revoked;
DROP INDEX IF EXISTS idx_oauth_access_refresh_revoked;
DROP INDEX IF EXISTS idx_agentsam_error_log_unresolved_created;
DROP INDEX IF EXISTS idx_agentsam_error_log_tool_execution_retention;
DROP INDEX IF EXISTS idx_agentsam_error_log_deploy_gate_retention;
DROP INDEX IF EXISTS idx_security_findings_open_tenant;
DROP INDEX IF EXISTS idx_secret_audit_tenant_created;
DROP INDEX IF EXISTS idx_agentsam_tools_active_plugin_account;
DROP INDEX IF EXISTS idx_github_webhook_app_hook_received;
