-- Work project ownership is account-scoped. Legacy user, tenant, workspace and
-- client fields are used only as guarded migration evidence; runtime access must
-- use projects.account_id exclusively.
ALTER TABLE projects
  ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_projects_account_updated_at
  ON projects(account_id, updated_at DESC);

-- Verified internal projects for Sam's active default account. The old Sam
-- tenant is retained as evidence only; account_memberships is the ownership
-- authority. Client labels are accepted only when they resolve to an internal
-- client record, except the explicitly identified personal portfolio project.
UPDATE projects
SET account_id = 'au_871d920d1233cbd1'
WHERE id IN (
  'proj_agentsam_sdk',
  'proj_mtfdw8ll_ho75wz',
  'proj_mrb5shkc_3kos2c',
  'proj_mt55d26w_exdowk',
  'inneranimalmedia',
  'proj_inneranimal_mcp_007',
  'proj_inneranimalmedia_003',
  'proj_iam_services_002',
  'proj_mcp_server_015',
  'proj_meaux_services_004',
  'proj_meauxide_010',
  'proj_legendary_os',
  'proj_sam_primeaux_portfolio_024',
  'proj_mcprimeaux_012',
  'proj_meauxcloud_018'
)
AND account_id IS NULL
AND owner_user_id = 'au_871d920d1233cbd1'
AND tenant_id = 'tenant_sam_primeaux'
AND EXISTS (
  SELECT 1
  FROM accounts a
  JOIN account_memberships m ON m.account_id = a.id
  WHERE a.id = 'au_871d920d1233cbd1'
    AND a.status = 'active'
    AND m.user_id = 'au_871d920d1233cbd1'
    AND m.role = 'owner'
    AND m.status = 'active'
)
AND EXISTS (
  SELECT 1
  FROM tenants t
  WHERE t.id = 'tenant_sam_primeaux'
    AND t.owner_account_id = 'au_c4bf765aff63b31f'
)
AND EXISTS (
  SELECT 1
  FROM workspaces w
  WHERE w.id = projects.workspace_id
    AND (
      w.user_id = 'au_871d920d1233cbd1'
      OR w.tenant_id = 'tenant_sam_primeaux'
      OR w.owner_tenant_id = 'tenant_sam_primeaux'
    )
)
AND (
  (projects.client_id IS NULL AND projects.client_name IS NULL)
  OR EXISTS (
    SELECT 1
    FROM clients c
    WHERE c.id = projects.client_id
      AND c.is_internal = 1
  )
  OR EXISTS (
    SELECT 1
    FROM clients c
    WHERE c.is_internal = 1
      AND lower(replace(coalesce(c.display_name, c.name), ' ', ''))
        = lower(replace(projects.client_name, ' ', ''))
  )
  OR (
    projects.id = 'proj_sam_primeaux_portfolio_024'
    AND projects.name = 'Sam Primeaux Portfolio'
    AND projects.client_name = 'Sam Primeaux'
    AND projects.client_id = 'client-sam-primeaux'
  )
);

-- MeauxCAD has a legacy workspace row, but it carries no user, tenant or owner
-- tenant linkage. Its exact project identity, Sam tenant, actor ownership and
-- normalized internal-company client label provide the bounded evidence set.
UPDATE projects
SET account_id = 'au_871d920d1233cbd1'
WHERE id = 'proj_meauxcad_025'
  AND account_id IS NULL
  AND name = 'MeauxCAD Platform'
  AND owner_user_id = 'au_871d920d1233cbd1'
  AND tenant_id = 'tenant_sam_primeaux'
  AND client_id = 'client-inneranimalmedia'
  AND client_name = 'InnerAnimalMedia'
  AND EXISTS (
    SELECT 1 FROM accounts a
    JOIN account_memberships m ON m.account_id = a.id
    WHERE a.id = 'au_871d920d1233cbd1'
      AND a.status = 'active'
      AND m.user_id = 'au_871d920d1233cbd1'
      AND m.role = 'owner'
      AND m.status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM tenants t
    WHERE t.id = 'tenant_sam_primeaux'
      AND t.owner_account_id = 'au_c4bf765aff63b31f'
  )
  AND EXISTS (
    SELECT 1 FROM clients c
    WHERE c.is_internal = 1
      AND lower(replace(coalesce(c.display_name, c.name), ' ', '')) = 'inneranimalmedia'
  );

-- Internal platform projects live in the platform tenant but their workspace
-- owner is Sam. Keep this explicit; do not infer ownership from tenant alone.
UPDATE projects
SET account_id = 'au_871d920d1233cbd1'
WHERE id IN ('proj_gorilla_mode', 'meauxcloud')
  AND account_id IS NULL
  AND owner_user_id = 'au_871d920d1233cbd1'
  AND tenant_id = 'tenant_platform'
  AND EXISTS (
    SELECT 1 FROM accounts a
    JOIN account_memberships m ON m.account_id = a.id
    WHERE a.id = 'au_871d920d1233cbd1'
      AND a.status = 'active'
      AND m.user_id = 'au_871d920d1233cbd1'
      AND m.role = 'owner'
      AND m.status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM workspaces w
    WHERE w.id = projects.workspace_id
      AND w.user_id = 'au_871d920d1233cbd1'
      AND w.owner_tenant_id = 'tenant_sam_primeaux'
  );

-- Meauxbility's current platform project has an exact internal client record.
UPDATE projects
SET account_id = 'au_871d920d1233cbd1'
WHERE id = 'meauxbility'
  AND account_id IS NULL
  AND owner_user_id = 'au_871d920d1233cbd1'
  AND tenant_id = 'tenant_meauxbility'
  AND client_id = 'client_meauxbility'
  AND EXISTS (
    SELECT 1 FROM clients c
    WHERE c.id = 'client_meauxbility' AND c.is_internal = 1
  )
  AND EXISTS (
    SELECT 1 FROM workspaces w
    WHERE w.id = projects.workspace_id
      AND w.user_id = 'au_871d920d1233cbd1'
      AND w.owner_tenant_id = 'tenant_sam_primeaux'
  )
  AND EXISTS (
    SELECT 1 FROM accounts a
    JOIN account_memberships m ON m.account_id = a.id
    WHERE a.id = 'au_871d920d1233cbd1'
      AND a.status = 'active'
      AND m.user_id = 'au_871d920d1233cbd1'
      AND m.role = 'owner'
      AND m.status = 'active'
  );

-- Standalone personal projects have no client, tenant or workspace association.
UPDATE projects
SET account_id = 'au_871d920d1233cbd1'
WHERE id IN ('proj_samspeaks_1d74fd', 'proj_localstudio_8949e0')
  AND account_id IS NULL
  AND owner_user_id = 'au_871d920d1233cbd1'
  AND tenant_id IS NULL
  AND workspace_id IS NULL
  AND client_id IS NULL
  AND client_name IS NULL
  AND EXISTS (
    SELECT 1 FROM accounts a
    JOIN account_memberships m ON m.account_id = a.id
    WHERE a.id = 'au_871d920d1233cbd1'
      AND a.status = 'active'
      AND m.user_id = 'au_871d920d1233cbd1'
      AND m.role = 'owner'
      AND m.status = 'active'
  );

-- Customer-owned projects: tenant owner account plus an active owner membership
-- must agree. Customer accounts may still be in onboarding/pending status.
UPDATE projects
SET account_id = 'au_61e0dd61ed95a3fd'
WHERE id = 'anything_floors'
  AND account_id IS NULL
  AND tenant_id = 'tenant_dylan_hollier'
  AND client_id = 'client_dylan_hollier'
  AND EXISTS (
    SELECT 1 FROM tenants t
    WHERE t.id = 'tenant_dylan_hollier'
      AND t.owner_account_id = 'au_61e0dd61ed95a3fd'
  )
  AND EXISTS (
    SELECT 1 FROM account_memberships m
    WHERE m.account_id = 'au_61e0dd61ed95a3fd'
      AND m.user_id = 'au_61e0dd61ed95a3fd'
      AND m.role = 'owner'
      AND m.status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM clients c
    WHERE c.id = 'client_dylan_hollier' AND c.is_internal = 0
  );

-- The customer website project shares the verified Anything Floors workspace.
UPDATE projects
SET account_id = 'au_61e0dd61ed95a3fd'
WHERE id = 'proj_anything_floors_017'
  AND account_id IS NULL
  AND owner_user_id = 'au_871d920d1233cbd1'
  AND tenant_id = 'tenant_sam_primeaux'
  AND workspace_id = 'ws_anythingfloorsandmore'
  AND client_name = 'Anything Floors & More'
  AND EXISTS (
    SELECT 1 FROM projects p
    WHERE p.id = 'anything_floors'
      AND p.account_id = 'au_61e0dd61ed95a3fd'
      AND p.workspace_id = projects.workspace_id
  );

UPDATE projects
SET account_id = 'au_9878d35b7e69647d'
WHERE id = 'shinshu_solutions'
  AND account_id IS NULL
  AND tenant_id = 'tenant_jake_waalk'
  AND client_id = 'client_jake_waalk'
  AND EXISTS (
    SELECT 1 FROM tenants t
    WHERE t.id = 'tenant_jake_waalk'
      AND t.owner_account_id = 'au_9878d35b7e69647d'
  )
  AND EXISTS (
    SELECT 1 FROM account_memberships m
    WHERE m.account_id = 'au_9878d35b7e69647d'
      AND m.user_id = 'au_9878d35b7e69647d'
      AND m.role = 'owner'
      AND m.status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM clients c
    WHERE c.id = 'client_jake_waalk' AND c.is_internal = 0
  );

UPDATE projects
SET account_id = 'au_ba72f622e273bffb'
WHERE id = 'newiberiachurchofchrist'
  AND account_id IS NULL
  AND tenant_id = 'tenant_kearn_dooley_ncnh'
  AND client_id = 'client_kearn_ncnh'
  AND EXISTS (
    SELECT 1 FROM tenants t
    WHERE t.id = 'tenant_kearn_dooley_ncnh'
      AND t.owner_account_id = 'au_ba72f622e273bffb'
  )
  AND EXISTS (
    SELECT 1 FROM account_memberships m
    WHERE m.account_id = 'au_ba72f622e273bffb'
      AND m.user_id = 'au_ba72f622e273bffb'
      AND m.role = 'owner'
      AND m.status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM clients c
    WHERE c.id = 'client_kearn_ncnh' AND c.is_internal = 0
  );

UPDATE projects
SET account_id = 'au_a32bc1ad95b04890'
WHERE id = 'paw_love'
  AND account_id IS NULL
  AND tenant_id = 'tenant_pawlove'
  AND client_id = 'client_pawlove'
  AND EXISTS (
    SELECT 1 FROM tenants t
    WHERE t.id = 'tenant_pawlove'
      AND t.owner_account_id = 'au_a32bc1ad95b04890'
  )
  AND EXISTS (
    SELECT 1 FROM account_memberships m
    WHERE m.account_id = 'au_a32bc1ad95b04890'
      AND m.user_id = 'au_a32bc1ad95b04890'
      AND m.role = 'owner'
      AND m.status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM clients c
    WHERE c.id = 'client_pawlove' AND c.is_internal = 0
  );

UPDATE projects
SET account_id = 'au_e435c673b33dc1c5'
WHERE id = 'pelican_peptides'
  AND account_id IS NULL
  AND tenant_id = 'tenant_natasha_cloteaux'
  AND client_id = 'client_natasha_cloteaux'
  AND EXISTS (
    SELECT 1 FROM tenants t
    WHERE t.id = 'tenant_natasha_cloteaux'
      AND t.owner_account_id = 'au_e435c673b33dc1c5'
  )
  AND EXISTS (
    SELECT 1 FROM account_memberships m
    WHERE m.account_id = 'au_e435c673b33dc1c5'
      AND m.user_id = 'au_e435c673b33dc1c5'
      AND m.role = 'owner'
      AND m.status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM clients c
    WHERE c.id = 'client_natasha_cloteaux' AND c.is_internal = 0
  );

-- Older customer website records are linked only when they share the exact
-- workspace with an already verified customer-owned project.
UPDATE projects
SET account_id = 'au_a32bc1ad95b04890'
WHERE id = 'proj_pawlove_009'
  AND account_id IS NULL
  AND owner_user_id = 'au_871d920d1233cbd1'
  AND tenant_id = 'tenant_sam_primeaux'
  AND workspace_id = 'ws_pawloverescue'
  AND client_name = 'Paw Love Rescue'
  AND EXISTS (
    SELECT 1 FROM projects p
    WHERE p.id = 'paw_love'
      AND p.account_id = 'au_a32bc1ad95b04890'
      AND p.workspace_id = projects.workspace_id
  );

UPDATE projects
SET account_id = 'au_e435c673b33dc1c5'
WHERE id = 'proj_pelican_peptides_016'
  AND account_id IS NULL
  AND owner_user_id = 'au_871d920d1233cbd1'
  AND tenant_id = 'tenant_sam_primeaux'
  AND workspace_id = 'ws_pelicanpeptides'
  AND client_name = 'Pelican Peptides'
  AND EXISTS (
    SELECT 1 FROM projects p
    WHERE p.id = 'pelican_peptides'
      AND p.account_id = 'au_e435c673b33dc1c5'
      AND p.workspace_id = projects.workspace_id
  );

-- Fuel & Free Time's tenant record is missing, but its exact client record names
-- Justin Molaison and the matching customer account has an active owner grant.
UPDATE projects
SET account_id = 'au_bf0f25e4afd68d7c'
WHERE id = 'proj_fuelnfreetime'
  AND account_id IS NULL
  AND owner_user_id = 'au_871d920d1233cbd1'
  AND tenant_id = 'tenant_sam_primeaux'
  AND workspace_id = 'ws_fuelnfreetime'
  AND client_id = 'client_fuelnfreetime'
  AND client_name = 'Fuel & Free Time'
  AND EXISTS (
    SELECT 1 FROM clients c
    WHERE c.id = 'client_fuelnfreetime'
      AND c.name = 'Fuel & Free Time'
      AND c.contact_name = 'Justin Molaison'
      AND c.is_internal = 0
  )
  AND EXISTS (
    SELECT 1 FROM accounts a
    JOIN account_memberships m ON m.account_id = a.id
    WHERE a.id = 'au_bf0f25e4afd68d7c'
      AND a.display_name = 'Justin Molaison'
      AND m.user_id = 'au_bf0f25e4afd68d7c'
      AND m.role = 'owner'
      AND m.status = 'active'
  );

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
