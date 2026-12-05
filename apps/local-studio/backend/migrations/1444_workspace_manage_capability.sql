-- Session workspace-root controls are first-party workspace management actions.
INSERT OR IGNORE INTO agentsam_capabilities
  (capability_key, domain, verb, description, is_mutating, is_active, created_at, updated_at)
VALUES
  ('workspace.manage', 'workspace', 'manage', 'Pin or clear the active workspace root for the current session.', 1, 1, unixepoch(), unixepoch());

UPDATE agentsam_plugins
   SET capabilities_json = CASE
     WHEN EXISTS (
       SELECT 1 FROM json_each(agentsam_plugins.capabilities_json)
       WHERE value = 'workspace.manage'
     ) THEN capabilities_json
     ELSE json_insert(capabilities_json, '$[#]', 'workspace.manage')
   END,
       updated_at = unixepoch()
 WHERE plugin_key = 'agentsam-rc';

UPDATE agentsam_tools
   SET capability_key = 'workspace.manage', updated_at = unixepoch()
 WHERE tool_key IN ('agentsam_checkout_root_clear', 'agentsam_checkout_root_pin')
   AND (capability_key IS NULL OR trim(capability_key) = '');

INSERT OR IGNORE INTO agentsam_tool_capabilities
  (tool_id, capability_key, requirement_type, is_primary, operations_json, created_at)
SELECT t.id, 'workspace.manage', 'required', 1,
       CASE WHEN t.tool_key IS NOT NULL AND t.handler_key IS NOT NULL AND t.tool_key <> t.handler_key
         THEN json_array(t.tool_key, t.handler_key)
         ELSE json_array(t.tool_key)
       END,
       unixepoch()
FROM agentsam_tools t
WHERE t.tool_key IN ('agentsam_checkout_root_clear', 'agentsam_checkout_root_pin')
  AND t.capability_key = 'workspace.manage';

INSERT INTO d1_migrations (name)
SELECT '1444_workspace_manage_capability.sql'
WHERE NOT EXISTS (
  SELECT 1 FROM d1_migrations WHERE name = '1444_workspace_manage_capability.sql'
);
