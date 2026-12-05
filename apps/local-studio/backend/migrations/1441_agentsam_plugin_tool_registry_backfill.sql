-- Backfill missing links and permission mappings in the existing AgentSam plugin registry.
-- No new tables or parallel registries are introduced.

-- Every plugin-owned tool must point to its canonical plugin definition.
UPDATE agentsam_tools
   SET plugin_id = (
     SELECT p.id FROM agentsam_plugins p
      WHERE p.plugin_key = agentsam_tools.plugin_key
      LIMIT 1
   ),
       updated_at = unixepoch()
 WHERE plugin_id IS NULL
   AND plugin_key IS NOT NULL
   AND EXISTS (SELECT 1 FROM agentsam_plugins p WHERE p.plugin_key = agentsam_tools.plugin_key);

-- Brand, Campaign and Sales already carry their per-tool permission definitions
-- in agentsam_plugins.config_json.tool_permissions. Project those into the
-- canonical capability catalog and tool-capability relation.
WITH permission_scopes AS (
  SELECT DISTINCT
    replace(scope.value, ':', '.') AS capability_key,
    CAST(json_extract(permission.value, '$.read_only') AS INTEGER) AS read_only,
    CAST(json_extract(permission.value, '$.requires_approval') AS INTEGER) AS requires_approval
  FROM agentsam_plugins p
  JOIN json_each(p.config_json, '$.tool_permissions') permission
  JOIN json_each(permission.value, '$.scopes') scope
  WHERE p.plugin_key IN ('agentsam-brand', 'agentsam-campaign', 'agentsam-sales')
)
INSERT OR IGNORE INTO agentsam_capabilities
  (capability_key, domain, verb, description, is_mutating, is_active, created_at, updated_at)
SELECT
  capability_key,
  substr(capability_key, 1, instr(capability_key, '.') - 1),
  substr(capability_key, instr(capability_key, '.') + 1),
  'Access to ' || replace(capability_key, '.', ' '),
  MAX(CASE WHEN COALESCE(read_only, 0) = 0 OR COALESCE(requires_approval, 0) = 1 THEN 1 ELSE 0 END),
  1,
  unixepoch(),
  unixepoch()
FROM permission_scopes
GROUP BY capability_key;

-- The plugin-level capability list is the union of the permission keys exposed
-- by its registered tools. These three plugins are typed MCP integrations.
UPDATE agentsam_plugins
   SET capabilities_json = (
         SELECT json_group_array(capability_key)
         FROM (
           SELECT DISTINCT replace(scope.value, ':', '.') AS capability_key
           FROM json_each(agentsam_plugins.config_json, '$.tool_permissions') permission
           JOIN json_each(permission.value, '$.scopes') scope
           ORDER BY capability_key
         )
       ),
       tool_lanes_json = CASE
         WHEN tool_lanes_json IS NULL OR tool_lanes_json = '[]' THEN '["typed"]'
         ELSE tool_lanes_json
       END,
       short_name = COALESCE(short_name, CASE plugin_key
         WHEN 'agentsam-brand' THEN 'Brand'
         WHEN 'agentsam-campaign' THEN 'Campaign'
         WHEN 'agentsam-sales' THEN 'Sales'
       END),
       updated_at = unixepoch()
 WHERE plugin_key IN ('agentsam-brand', 'agentsam-campaign', 'agentsam-sales');

-- Restore each tool's primary capability from its first declared permission scope.
UPDATE agentsam_tools
   SET capability_key = (
     SELECT replace(scope.value, ':', '.')
     FROM agentsam_plugins p
     JOIN json_each(p.config_json, '$.tool_permissions') permission
     JOIN json_each(permission.value, '$.scopes') scope
     WHERE p.plugin_key = agentsam_tools.plugin_key
       AND json_extract(permission.value, '$.id') = agentsam_tools.tool_key
     ORDER BY CAST(scope.key AS INTEGER)
     LIMIT 1
   ),
       updated_at = unixepoch()
 WHERE plugin_key IN ('agentsam-brand', 'agentsam-campaign', 'agentsam-sales')
   AND EXISTS (
     SELECT 1
     FROM agentsam_plugins p
     JOIN json_each(p.config_json, '$.tool_permissions') permission
     WHERE p.plugin_key = agentsam_tools.plugin_key
       AND json_extract(permission.value, '$.id') = agentsam_tools.tool_key
   );

-- Persist every required scope for each tool. operations_json stores the
-- registered operation/handler identifiers; it does not infer operations from
-- capability names.
WITH permission_scopes AS (
  SELECT
    t.id AS tool_id,
    replace(scope.value, ':', '.') AS capability_key,
    CAST(scope.key AS INTEGER) AS scope_index,
    t.handler_key
  FROM agentsam_tools t
  JOIN agentsam_plugins p ON p.plugin_key = t.plugin_key
  JOIN json_each(p.config_json, '$.tool_permissions') permission
  JOIN json_each(permission.value, '$.scopes') scope
    ON json_extract(permission.value, '$.id') = t.tool_key
  WHERE p.plugin_key IN ('agentsam-brand', 'agentsam-campaign', 'agentsam-sales')
)
INSERT INTO agentsam_tool_capabilities
  (tool_id, capability_key, requirement_type, is_primary, operations_json, created_at)
SELECT tool_id, capability_key, 'required', CASE WHEN scope_index = 0 THEN 1 ELSE 0 END,
       json_array(handler_key), unixepoch()
FROM permission_scopes
WHERE 1
ON CONFLICT(tool_id, capability_key) DO UPDATE SET
  requirement_type = excluded.requirement_type,
  is_primary = excluded.is_primary,
  operations_json = excluded.operations_json;

-- Complete the remaining plugin-owned tools whose primary capability is already
-- unambiguous from their plugin catalog. Keep legacy inactive tools inactive.
INSERT OR IGNORE INTO agentsam_capabilities
  (capability_key, domain, verb, description, is_mutating, is_active, created_at, updated_at)
VALUES
  ('notification.push', 'notification', 'push', 'Send in-app and browser push notifications.', 1, 1, unixepoch(), unixepoch());

UPDATE agentsam_tools
   SET capability_key = CASE plugin_key
     WHEN 'google-drive' THEN 'drive.read'
     WHEN 'resend' THEN 'email.send'
     WHEN 'web-push' THEN 'notification.push'
     ELSE capability_key
   END,
       updated_at = unixepoch()
 WHERE plugin_key IN ('google-drive', 'resend', 'web-push')
   AND (capability_key IS NULL OR trim(capability_key) = '')
   AND tool_key IN ('gdrive_list', 'resend_send_broadcast', 'resend_send_email', 'agentsam_notify');

-- Any remaining plugin tool with a known primary capability receives its
-- canonical mapping. This does not enable inactive tools or change account policy.
INSERT INTO agentsam_tool_capabilities
  (tool_id, capability_key, requirement_type, is_primary, operations_json, created_at)
SELECT t.id, t.capability_key, 'required', 1, json_array(t.handler_key), unixepoch()
FROM agentsam_tools t
JOIN agentsam_capabilities c ON c.capability_key = t.capability_key AND c.is_active = 1
WHERE t.plugin_key IS NOT NULL
  AND t.capability_key IS NOT NULL
  AND trim(t.capability_key) <> ''
  AND t.handler_key IS NOT NULL
  AND trim(t.handler_key) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM agentsam_tool_capabilities tc WHERE tc.tool_id = t.id
  );

-- Older plugin mappings were created without operations_json. The SDK's existing
-- registration contract uses handler_key as the default registered operation.
UPDATE agentsam_tool_capabilities
   SET operations_json = (
     SELECT json_array(t.handler_key)
     FROM agentsam_tools t
     WHERE t.id = agentsam_tool_capabilities.tool_id
   )
 WHERE (operations_json IS NULL OR trim(operations_json) = '' OR operations_json = '[]')
   AND EXISTS (
     SELECT 1 FROM agentsam_tools t
     WHERE t.id = agentsam_tool_capabilities.tool_id
       AND t.plugin_key IS NOT NULL
       AND t.handler_key IS NOT NULL
       AND trim(t.handler_key) <> ''
   );

-- Record the applied migration in the existing D1 migration ledger.
INSERT INTO d1_migrations (name)
SELECT '1441_agentsam_plugin_tool_registry_backfill.sql'
WHERE NOT EXISTS (
  SELECT 1 FROM d1_migrations WHERE name = '1441_agentsam_plugin_tool_registry_backfill.sql'
);
