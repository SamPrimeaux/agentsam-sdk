-- agentsam-engine: d1
-- The Work project remains the authority. Never infer an ownership transfer
-- from a creator/user identifier or a workspace label.
ALTER TABLE projects ADD COLUMN owner_account_id TEXT REFERENCES accounts(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_work_projects_owner_account ON projects(owner_account_id);

INSERT INTO agentsam_capabilities (capability_key,domain,verb,description,is_mutating)
VALUES ('work.project.read','work.project','read','Read a selected account-owned Work project and linked ticket statuses.',0)
ON CONFLICT(capability_key) DO NOTHING;
INSERT INTO agentsam_tools (id,tool_name,tool_key,display_name,tool_category,handler_type,handler_key,capability_key,description,input_schema,output_schema)
VALUES ('ast_work_project_context_read','work_project_context_read','work_project_context_read','Read Work project context','work','workflow','work_project_context_read','work.project.read',
        'Read an account-owned project for Workflow Canvas. No external connections.',
        '{"type":"object","required":["project_id"],"properties":{"project_id":{"type":"string"}}}','{"type":"object"}')
ON CONFLICT(id) DO NOTHING;
INSERT INTO agentsam_tool_policy (tool_id,risk_level,dispatch_target,connector_access_class)
VALUES ('ast_work_project_context_read','low','internal','read')
ON CONFLICT(tool_id) DO NOTHING;
INSERT INTO agentsam_tool_capabilities (tool_id,capability_key,is_primary)
VALUES ('ast_work_project_context_read','work.project.read',1)
ON CONFLICT(tool_id,capability_key) DO NOTHING;
