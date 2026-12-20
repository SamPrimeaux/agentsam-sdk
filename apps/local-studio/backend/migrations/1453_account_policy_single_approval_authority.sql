-- agentsam-engine: d1
-- Targets the deployed business D1 schema (`agentsam_tools`) — Postgres appliers skip it.
--
-- Plugin installation and granted OAuth scopes are the plugin authorization boundary.
-- Retire legacy per-tool approval flags and RC bootstrap allowlist grants. The
-- account-wide agentsam_account_policy remains the only execution-approval source.
UPDATE agentsam_tools
SET requires_approval=0, requires_confirmation=0
WHERE requires_approval<>0 OR requires_confirmation<>0;

UPDATE agentsam_tool_policy
SET requires_approval=0, requires_confirmation=0
WHERE requires_approval<>0 OR requires_confirmation<>0;

DELETE FROM agentsam_mcp_allowlist
WHERE notes='agentsam-rc-default-toolset-v1';
