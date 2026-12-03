-- Local Studio's device database. The graph contract mirrors the platform tables.
CREATE TABLE IF NOT EXISTS agentsam_workflows (
 id TEXT PRIMARY KEY, workflow_key TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0),
 scope_type TEXT NOT NULL CHECK(scope_type IN ('platform','account')), account_id TEXT,
 project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
 display_name TEXT NOT NULL CHECK(length(trim(display_name)) > 0), description TEXT, entry_node_key TEXT,
 lifecycle TEXT NOT NULL CHECK(lifecycle IN ('draft','active','disabled','retired')),
 input_schema_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(input_schema_json)),
 output_schema_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(output_schema_json)),
 metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),
 ui_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(ui_json)),
 created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
 CHECK((scope_type='platform' AND account_id IS NULL) OR (scope_type='account' AND account_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS agentsam_workflow_nodes (
 id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES agentsam_workflows(id) ON DELETE CASCADE,
 node_key TEXT NOT NULL CHECK(length(trim(node_key)) > 0),
 node_kind TEXT NOT NULL CHECK(node_kind IN ('action','agent','branch','approval','parallel','join','output')),
 title TEXT NOT NULL CHECK(length(trim(title)) > 0), description TEXT,
 resolution_mode TEXT, capability_key TEXT, pinned_tool_id TEXT, agent_profile_id TEXT,
 config_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(config_json)),
 input_schema_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(input_schema_json)),
 output_schema_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(output_schema_json)),
 retry_policy_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(retry_policy_json)),
 timeout_ms INTEGER CHECK(timeout_ms IS NULL OR timeout_ms > 0),
 ui_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(ui_json)),
 UNIQUE(workflow_id,node_key),
 CHECK(COALESCE((node_kind='action' AND ((resolution_mode='routed' AND capability_key IS NOT NULL AND pinned_tool_id IS NULL) OR (resolution_mode='pinned' AND pinned_tool_id IS NOT NULL))) OR
 (node_kind<>'action' AND resolution_mode IS NULL AND capability_key IS NULL AND pinned_tool_id IS NULL),0))
);
CREATE TABLE IF NOT EXISTS agentsam_workflow_edges (
 id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES agentsam_workflows(id) ON DELETE CASCADE,
 from_node_key TEXT NOT NULL, to_node_key TEXT NOT NULL,
 condition_type TEXT NOT NULL CHECK(condition_type IN ('always','status','field','branch')),
 condition_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(condition_json)), priority INTEGER NOT NULL DEFAULT 0,
 is_fallback INTEGER NOT NULL DEFAULT 0 CHECK(is_fallback IN (0,1)),
 ui_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(ui_json)),
 CHECK(from_node_key <> to_node_key),
 FOREIGN KEY(workflow_id,from_node_key) REFERENCES agentsam_workflow_nodes(workflow_id,node_key) ON DELETE CASCADE,
 FOREIGN KEY(workflow_id,to_node_key) REFERENCES agentsam_workflow_nodes(workflow_id,node_key) ON DELETE CASCADE,
 UNIQUE(workflow_id,from_node_key,to_node_key,condition_type,priority)
);
CREATE TABLE IF NOT EXISTS agentsam_workflow_triggers (
 id TEXT PRIMARY KEY, trigger_type TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, description TEXT,
 is_active INTEGER NOT NULL DEFAULT 1, requires_approval INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 50,
 created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS agentsam_workflow_runs (
 id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES agentsam_workflows(id) ON DELETE RESTRICT,
 account_id TEXT NOT NULL, project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
 trigger_kind TEXT NOT NULL DEFAULT 'manual'
 CHECK(trigger_kind IN ('manual','agent','agent_chat','cursor','github_push','webhook','scheduled','cicd','deploy','api','hook')),
 trigger_ref TEXT, status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','waiting','completed','failed','cancelled','timed_out')),
 waiting_reason TEXT CHECK(waiting_reason IN ('human_input','external_event','sleep','retry')),
 input_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(input_json)),
 output_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(output_json)),
 error_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(error_json)),
 cf_workflow_instance_id TEXT, parent_run_id TEXT REFERENCES agentsam_workflow_runs(id) ON DELETE SET NULL,
 retry_of_run_id TEXT REFERENCES agentsam_workflow_runs(id) ON DELETE SET NULL,
 metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),
 created_at INTEGER NOT NULL DEFAULT (unixepoch()), started_at INTEGER, heartbeat_at INTEGER, completed_at INTEGER,
 updated_at INTEGER NOT NULL DEFAULT (unixepoch()), UNIQUE(account_id,id)
);

CREATE INDEX IF NOT EXISTS idx_agentsam_workflows_account_project_updated
 ON agentsam_workflows(account_id, project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agentsam_workflow_runs_account_project_created
 ON agentsam_workflow_runs(account_id, project_id, created_at DESC);

-- Execution receipts use the shared agentsam_execution_steps ledger.
