-- agentsam-engine: d1
-- Account policy is additive until legacy scoped consumers are migrated.
CREATE TABLE IF NOT EXISTS agentsam_account_policy (
 account_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 approval_mode TEXT NOT NULL DEFAULT 'ask' CHECK(approval_mode IN ('ask','auto','custom')),
 terminal_enabled INTEGER NOT NULL DEFAULT 0 CHECK(terminal_enabled IN (0,1)),
 network_enabled INTEGER NOT NULL DEFAULT 1 CHECK(network_enabled IN (0,1)),
 mcp_enabled INTEGER NOT NULL DEFAULT 1 CHECK(mcp_enabled IN (0,1)),
 subagents_enabled INTEGER NOT NULL DEFAULT 0 CHECK(subagents_enabled IN (0,1)),
 parallel_execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK(parallel_execution_enabled IN (0,1)),
 external_file_protection INTEGER NOT NULL DEFAULT 1 CHECK(external_file_protection IN (0,1)),
 file_deletion_protection INTEGER NOT NULL DEFAULT 1 CHECK(file_deletion_protection IN (0,1)),
 require_tool_allowlist INTEGER NOT NULL DEFAULT 1 CHECK(require_tool_allowlist IN (0,1)),
 max_tool_risk TEXT NOT NULL DEFAULT 'medium' CHECK(max_tool_risk IN ('low','medium','high','critical')),
 max_spawn_depth INTEGER NOT NULL DEFAULT 1 CHECK(max_spawn_depth BETWEEN 0 AND 5),
 max_tool_chain_depth INTEGER NOT NULL DEFAULT 8 CHECK(max_tool_chain_depth BETWEEN 1 AND 128),
 max_cost_per_call_usd REAL CHECK(max_cost_per_call_usd IS NULL OR max_cost_per_call_usd>=0),
 max_cost_per_session_usd REAL CHECK(max_cost_per_session_usd IS NULL OR max_cost_per_session_usd>=0),
 rules_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(rules_json) AND json_type(rules_json)='object'),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO agentsam_account_policy (account_id,approval_mode,terminal_enabled,network_enabled,mcp_enabled,subagents_enabled,parallel_execution_enabled,external_file_protection,file_deletion_protection,require_tool_allowlist,max_tool_risk,max_spawn_depth,max_tool_chain_depth,max_cost_per_call_usd,max_cost_per_session_usd,rules_json,updated_at)
SELECT p.user_id,CASE p.auto_run_mode WHEN 'allowlist' THEN 'auto' ELSE 'ask' END,
CASE WHEN p.can_run_pty=1 THEN 1 ELSE 0 END,
CASE WHEN p.web_search_enabled=1 OR p.web_fetch_enabled=1 THEN 1 ELSE 0 END,
1,CASE WHEN p.allow_subagent_spawn=1 THEN 1 ELSE 0 END,
CASE WHEN p.allow_fanout_execution=1 THEN 1 ELSE 0 END,
CASE WHEN p.external_file_protection=0 THEN 0 ELSE 1 END,
CASE WHEN p.file_deletion_protection=0 THEN 0 ELSE 1 END,
CASE WHEN p.require_allowlist_for_mcp=0 THEN 0 ELSE 1 END,
CASE WHEN p.tool_risk_level_max IN ('low','medium','high','critical') THEN p.tool_risk_level_max ELSE 'medium' END,
MAX(0,MIN(5,COALESCE(p.max_spawn_depth,1))),MAX(1,MIN(128,COALESCE(p.max_tool_chain_depth,8))),
CASE WHEN p.max_cost_per_call_usd>=0 THEN p.max_cost_per_call_usd END,
CASE WHEN p.max_cost_per_session_usd>=0 THEN p.max_cost_per_session_usd END,
json_object('filesystem',json_object('follow_symlinks',json(CASE WHEN p.ignore_symlinks=1 THEN 'false' ELSE 'true' END)),
'browser',json_object('search_enabled',json(CASE WHEN p.web_search_enabled=1 THEN 'true' ELSE 'false' END),'fetch_enabled',json(CASE WHEN p.web_fetch_enabled=1 THEN 'true' ELSE 'false' END),'protection',json(CASE WHEN p.browser_protection=1 THEN 'true' ELSE 'false' END)),
'execution',json_object('allow_platform_fallback',json(CASE WHEN p.allow_platform_fallback=1 THEN 'true' ELSE 'false' END),'terminal_ai_enabled',json(CASE WHEN p.terminal_ai_enabled=1 THEN 'true' ELSE 'false' END)),
'mcp',json_object('protection',json(CASE WHEN p.mcp_tools_protection=0 THEN 'false' ELSE 'true' END)),
'models',json_object('max_tier',COALESCE(p.allowed_model_tier_max,4))),
p.updated_at FROM agentsam_user_policy p JOIN accounts a ON a.id=p.user_id WHERE p.workspace_id=''
ON CONFLICT(account_id) DO NOTHING;
