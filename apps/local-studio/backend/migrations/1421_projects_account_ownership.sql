-- agentsam-engine: d1
-- Work project ownership is account-scoped. Runtime authorization uses
-- projects.account_id and account_memberships; legacy user/tenant/workspace
-- columns are not authorization fallbacks.
--
-- This portable SDK migration establishes the ownership column and the
-- read-only Work project-context capability. It deliberately does not backfill
-- historical project rows: ownership evidence is deployment-specific and must
-- be reconciled by an authorized account operation, not by hardcoded user,
-- tenant, client, or project identifiers in a reusable migration.
ALTER TABLE projects
  ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_projects_account_updated_at
  ON projects(account_id, updated_at DESC);

-- Register the built-in, read-only project-context capability. No account grant
-- is seeded: an account owner/admin must explicitly trust it in Workflow Canvas.
INSERT INTO agentsam_capabilities (
  capability_key, domain, verb, description, is_mutating, is_active
) VALUES (
  'work.project.read', 'work.project', 'read',
  'Read one account-owned project and its explicitly linked tickets.', 0, 1
)
ON CONFLICT(capability_key) DO UPDATE SET
  domain = excluded.domain,
  verb = excluded.verb,
  description = excluded.description,
  is_mutating = 0,
  is_active = 1,
  updated_at = unixepoch();

INSERT INTO agentsam_tools (
  id, tool_name, display_name, tool_category, handler_type, description,
  input_schema, output_schema, risk_level, requires_approval,
  requires_confirmation, max_calls_per_session, is_active, is_global,
  tool_key, capability_key, handler_key, dispatch_target,
  connector_access_class, account_id
) VALUES (
  'ast_work_project_context_read',
  'work_project_context_read',
  'Read Work project context',
  'workflow',
  'workflow',
  'Read one project from the selected account and only tickets explicitly linked to that project.',
  '{"type":"object","required":["project_id"],"properties":{"project_id":{"type":"string","minLength":1,"maxLength":128}},"additionalProperties":false}',
  '{"type":"object","required":["project","tickets","evidence"],"properties":{"project":{"type":"object"},"tickets":{"type":"array"},"evidence":{"type":"array"}},"additionalProperties":false}',
  'low', 0, 0, NULL, 1, 1,
  'work_project_context_read', 'work.project.read', 'work_project_context_read',
  'internal', 'read', NULL
)
ON CONFLICT(id) DO UPDATE SET
  tool_name = excluded.tool_name,
  display_name = excluded.display_name,
  tool_category = excluded.tool_category,
  handler_type = excluded.handler_type,
  description = excluded.description,
  input_schema = excluded.input_schema,
  output_schema = excluded.output_schema,
  risk_level = 'low',
  requires_approval = 0,
  requires_confirmation = 0,
  max_calls_per_session = NULL,
  is_active = 1,
  is_global = 1,
  tool_key = excluded.tool_key,
  capability_key = excluded.capability_key,
  handler_key = excluded.handler_key,
  dispatch_target = 'internal',
  connector_access_class = 'read',
  account_id = NULL,
  updated_at = unixepoch();

INSERT INTO agentsam_tool_policy (
  tool_id, risk_level, requires_approval, requires_confirmation,
  dispatch_target, connector_access_class, max_calls_per_session
) VALUES (
  'ast_work_project_context_read', 'low', 0, 0, 'internal', 'read', NULL
)
ON CONFLICT(tool_id) DO UPDATE SET
  risk_level = 'low',
  requires_approval = 0,
  requires_confirmation = 0,
  dispatch_target = 'internal',
  connector_access_class = 'read',
  max_calls_per_session = NULL,
  updated_at = unixepoch();

INSERT INTO agentsam_tool_capabilities (
  tool_id, capability_key, requirement_type, is_primary
) VALUES (
  'ast_work_project_context_read', 'work.project.read', 'required', 1
)
ON CONFLICT(tool_id, capability_key) DO UPDATE SET
  requirement_type = 'required',
  is_primary = 1;
