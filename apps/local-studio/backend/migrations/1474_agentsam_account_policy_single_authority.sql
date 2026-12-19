-- agentsam-engine: d1
-- Plugin OAuth consent is the capability grant. Tool definitions and tool-policy
-- rows no longer create a second per-tool approval/allowlist gate.
INSERT OR IGNORE INTO agentsam_account_policy (
  account_id, approval_mode, terminal_enabled, network_enabled, mcp_enabled,
  require_tool_allowlist, max_tool_risk
)
SELECT id, 'auto', 1, 1, 1, 0, 'high' FROM accounts;

UPDATE agentsam_account_policy
SET require_tool_allowlist=0,
    version=version+1,
    updated_at=datetime('now')
WHERE require_tool_allowlist<>0;

-- Retire legacy approval flags for plugin-owned tools only. Built-in operational
-- tools keep their domain-specific safeguards; plugin execution uses account policy.
UPDATE agentsam_tools
SET requires_approval=0, requires_confirmation=0
WHERE (plugin_id IS NOT NULL OR plugin_key IS NOT NULL)
  AND (requires_approval<>0 OR requires_confirmation<>0);

UPDATE agentsam_tool_policy
SET requires_approval=0, requires_confirmation=0
WHERE tool_id IN (
  SELECT id FROM agentsam_tools WHERE plugin_id IS NOT NULL OR plugin_key IS NOT NULL
)
AND (requires_approval<>0 OR requires_confirmation<>0);

-- Remove only the generated default RC allowlist rows. The legacy table remains
-- for compatibility, but the runtime no longer consults it for plugin execution.
DELETE FROM agentsam_mcp_allowlist
WHERE notes='agentsam-rc-default-toolset-v1';

CREATE TRIGGER IF NOT EXISTS agentsam_account_policy_seed_after_account_insert
AFTER INSERT ON accounts
BEGIN
  INSERT OR IGNORE INTO agentsam_account_policy (
    account_id, approval_mode, terminal_enabled, network_enabled, mcp_enabled,
    require_tool_allowlist, max_tool_risk
  ) VALUES (NEW.id, 'auto', 1, 1, 1, 0, 'high');
END;
