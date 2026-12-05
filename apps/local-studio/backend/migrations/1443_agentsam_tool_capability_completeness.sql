-- Complete the existing first-party and plugin tool capability registry.
-- Capability definitions remain in agentsam_capabilities; per-tool grants and
-- operations remain in agentsam_tool_capabilities. No new registry is created.

-- Restore the one legacy tool_key from its stable registered tool_name.
UPDATE agentsam_tools
   SET tool_key = tool_name,
       updated_at = unixepoch()
 WHERE tool_key IS NULL
   AND tool_name IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM agentsam_tools other
     WHERE other.tool_key = agentsam_tools.tool_name AND other.id <> agentsam_tools.id
   );

-- Assign only unambiguous first-party capability keys from the tool's documented
-- purpose and the already-declared AgentSam capability vocabulary.
UPDATE agentsam_tools
   SET capability_key = CASE tool_key
     WHEN 'agentsam_search_tools' THEN 'catalog.read'
     WHEN 'agentsam_repo_intelligence' THEN 'code.inspect'
     WHEN 'browser_screenshot' THEN 'browser.capture'
     WHEN 'browser_evaluate_script' THEN 'browser.execute'
     WHEN 'cloudflare_whoami' THEN 'cloudflare.read'
     WHEN 'agentsam_github_grep' THEN 'github.read'
     WHEN 'agentsam_grep' THEN 'file.search'
     WHEN 'agentsam_gh_pr_list' THEN 'github.read'
     WHEN 'agentsam_knowledge_ingest_segment' THEN 'memory.write'
     WHEN 'agentsam_memory_commit' THEN 'memory.write'
     WHEN 'agentsam_d1_validate_migration' THEN 'd1.read'
     WHEN 'agentsam_ship_check' THEN 'platform.audit'
     WHEN 'agentsam_checkout_root_get' THEN 'workspace.read'
     ELSE capability_key
   END,
       updated_at = unixepoch()
 WHERE capability_key IS NULL
   AND tool_key IN (
     'agentsam_search_tools', 'agentsam_repo_intelligence', 'browser_screenshot',
     'browser_evaluate_script', 'cloudflare_whoami', 'agentsam_github_grep',
     'agentsam_grep', 'agentsam_gh_pr_list', 'agentsam_knowledge_ingest_segment',
     'agentsam_memory_commit', 'agentsam_d1_validate_migration', 'agentsam_ship_check',
     'agentsam_checkout_root_get'
   );

-- Every capability referenced by a plugin or tool must have a canonical
-- definition. Domain/verb are derived from the existing dotted capability key.
WITH referenced_capabilities AS (
  SELECT DISTINCT j.value AS capability_key
  FROM agentsam_plugins p
  JOIN json_each(p.capabilities_json) j
  WHERE json_valid(p.capabilities_json)
    AND j.type = 'text'
    AND trim(j.value) <> ''
  UNION
  SELECT DISTINCT capability_key
  FROM agentsam_tools
  WHERE capability_key IS NOT NULL AND trim(capability_key) <> ''
)
INSERT OR IGNORE INTO agentsam_capabilities
  (capability_key, domain, verb, description, is_mutating, is_active, created_at, updated_at)
SELECT
  capability_key,
  CASE WHEN instr(capability_key, '.') > 0
    THEN substr(capability_key, 1, instr(capability_key, '.') - 1)
    ELSE capability_key END,
  CASE WHEN instr(capability_key, '.') > 0
    THEN substr(capability_key, instr(capability_key, '.') + 1)
    ELSE 'use' END,
  'Access to ' || replace(capability_key, '.', ' '),
  CASE WHEN capability_key LIKE '%.write'
      OR capability_key LIKE '%.create'
      OR capability_key LIKE '%.delete'
      OR capability_key LIKE '%.remove'
      OR capability_key LIKE '%.send'
      OR capability_key LIKE '%.modify'
      OR capability_key LIKE '%.sync'
      OR capability_key LIKE '%.publish'
      OR capability_key LIKE '%.deploy'
      OR capability_key LIKE '%.execute'
      OR capability_key LIKE '%.manage'
      OR capability_key LIKE '%.restore'
      OR capability_key LIKE '%.commit'
      OR capability_key LIKE '%.migrate'
      OR capability_key LIKE '%.request'
      OR capability_key LIKE '%.dispatch'
      OR capability_key LIKE '%.run'
    THEN 1 ELSE 0 END,
  1,
  unixepoch(),
  unixepoch()
FROM referenced_capabilities;

-- Attach all tools with an explicit capability and executable handler to the
-- canonical mapping table. Existing tool activation state is unchanged.
INSERT OR IGNORE INTO agentsam_tool_capabilities
  (tool_id, capability_key, requirement_type, is_primary, operations_json, created_at)
SELECT
  t.id,
  t.capability_key,
  'required',
  1,
  CASE
    WHEN t.tool_key IS NOT NULL AND t.handler_key IS NOT NULL AND t.tool_key <> t.handler_key
      THEN json_array(t.tool_key, t.handler_key)
    WHEN t.tool_key IS NOT NULL THEN json_array(t.tool_key)
    ELSE json_array(t.handler_key)
  END,
  unixepoch()
FROM agentsam_tools t
JOIN agentsam_capabilities c ON c.capability_key = t.capability_key AND c.is_active = 1
WHERE t.capability_key IS NOT NULL
  AND trim(t.capability_key) <> ''
  AND t.handler_key IS NOT NULL
  AND trim(t.handler_key) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM agentsam_tool_capabilities tc WHERE tc.tool_id = t.id
  );

-- Fill missing operation lists on existing mappings without losing either
-- stable tool_key or handler_key aliases. Explicit multi-operation mappings stay.
UPDATE agentsam_tool_capabilities
   SET operations_json = (
     SELECT CASE
       WHEN t.tool_key IS NOT NULL AND t.handler_key IS NOT NULL AND t.tool_key <> t.handler_key
         THEN json_array(t.tool_key, t.handler_key)
       WHEN t.tool_key IS NOT NULL THEN json_array(t.tool_key)
       WHEN t.handler_key IS NOT NULL THEN json_array(t.handler_key)
       ELSE '[]'
     END
     FROM agentsam_tools t
     WHERE t.id = agentsam_tool_capabilities.tool_id
   )
 WHERE operations_json IS NULL OR trim(operations_json) = '' OR operations_json = '[]';

INSERT INTO d1_migrations (name)
SELECT '1443_agentsam_tool_capability_completeness.sql'
WHERE NOT EXISTS (
  SELECT 1 FROM d1_migrations WHERE name = '1443_agentsam_tool_capability_completeness.sql'
);
