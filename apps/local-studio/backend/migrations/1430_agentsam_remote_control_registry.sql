-- agentsam-engine: d1
-- Register the first-party AgentSam Remote Control MCP transport identity.
-- Tools and permissions remain exclusively in the canonical AgentSam registries.

-- If both keys exist, move account installations and OAuth grants to the new key first.
INSERT OR IGNORE INTO agentsam_plugin_installations
  (account_id,plugin_id,instance_key,enabled,setup_status,secret_ref,resource_scope_json,config_json,created_at,updated_at)
SELECT old_install.account_id,new_plugin.id,old_install.instance_key,old_install.enabled,old_install.setup_status,
       old_install.secret_ref,old_install.resource_scope_json,old_install.config_json,old_install.created_at,old_install.updated_at
FROM agentsam_plugin_installations old_install
JOIN agentsam_plugins old_plugin ON old_plugin.id=old_install.plugin_id AND old_plugin.plugin_key='agentsam-studio-mcp'
JOIN agentsam_plugins new_plugin ON new_plugin.plugin_key='agentsam-rc';

INSERT OR IGNORE INTO agentsam_plugin_oauth_grants
  (account_id,plugin_id,client_id,resource_url,issuer_url,credentials_ciphertext,scopes_json,expires_at,connected_at,updated_at)
SELECT grant_row.account_id,new_plugin.id,grant_row.client_id,grant_row.resource_url,grant_row.issuer_url,
       grant_row.credentials_ciphertext,grant_row.scopes_json,grant_row.expires_at,grant_row.connected_at,grant_row.updated_at
FROM agentsam_plugin_oauth_grants grant_row
JOIN agentsam_plugins old_plugin
  ON (grant_row.plugin_id=old_plugin.id OR grant_row.plugin_id=old_plugin.plugin_key)
 AND old_plugin.plugin_key='agentsam-studio-mcp'
JOIN agentsam_plugins new_plugin ON new_plugin.plugin_key='agentsam-rc';
DELETE FROM agentsam_plugin_oauth_grants
 WHERE (plugin_id IN (SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-studio-mcp')
        OR plugin_id='agentsam-studio-mcp')
   AND EXISTS (SELECT 1 FROM agentsam_plugins WHERE plugin_key='agentsam-rc');
UPDATE agentsam_plugin_oauth_states SET plugin_id='agentsam-rc' WHERE plugin_id='agentsam-studio-mcp';

DELETE FROM agentsam_tools AS legacy
WHERE legacy.plugin_key='agentsam-studio-mcp'
  AND EXISTS (SELECT 1 FROM agentsam_tools current
              WHERE current.plugin_key='agentsam-rc' AND current.tool_name=legacy.tool_name);
UPDATE agentsam_tools
   SET plugin_key='agentsam-rc',
       plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc')
 WHERE plugin_key='agentsam-studio-mcp'
   AND EXISTS (SELECT 1 FROM agentsam_plugins WHERE plugin_key='agentsam-rc');

DELETE FROM agentsam_plugin_installations
 WHERE plugin_id IN (SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-studio-mcp')
   AND EXISTS (SELECT 1 FROM agentsam_plugins WHERE plugin_key='agentsam-rc');
DELETE FROM agentsam_plugins
 WHERE plugin_key='agentsam-studio-mcp'
   AND EXISTS (SELECT 1 FROM agentsam_plugins WHERE plugin_key='agentsam-rc');

-- Preserve the existing plugin row and its ID when only the old key exists.
UPDATE agentsam_plugins
   SET plugin_key='agentsam-rc'
 WHERE plugin_key='agentsam-studio-mcp'
   AND NOT EXISTS (SELECT 1 FROM agentsam_plugins WHERE plugin_key='agentsam-rc');

-- When the old row was the only definition, its references keep the same plugin ID
-- but key-based records still need the forward rename.
UPDATE agentsam_tools
   SET plugin_key='agentsam-rc',
       plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc')
 WHERE plugin_key='agentsam-studio-mcp';
UPDATE agentsam_plugin_oauth_grants
   SET plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc')
 WHERE plugin_id='agentsam-studio-mcp';

-- The plugin definition is global; OAuth grants and tool execution remain account-bound.
INSERT OR IGNORE INTO agentsam_plugins
  (plugin_key,family_key,version,provider_key,plugin_kind,category,display_name,short_name,description,
   mention_aliases_json,endpoint_url,transport,auth_type,oauth_connect_url,capabilities_json,tool_lanes_json,
   config_json,metadata_json,composer_visible,settings_visible,sort_priority,health_strategy)
VALUES
  ('agentsam-rc','connections','1.0.0','agentsam','mcp','developer-tools','AgentSam Remote Control','Remote Control',
   'MCP transport for the AgentSam tools and capabilities authorized to the connected account.',
   '["@agentsam-rc"]',NULL,'remote_jsonrpc','oauth',NULL,'[]','[]',
   '{"scope_source":"agentsam_capabilities","tool_source":"v_agentsam_tools_runtime","default_scope_policy":"active_non_mutating_capabilities"}',
   '{"first_party":true,"standard_mcp":true,"identity_mode":"oauth_state_bound","connect_label":"Connect AgentSam"}',
   0,1,5,'mcp_ping');

UPDATE agentsam_plugins
   SET family_key='connections',
       provider_key='agentsam',
       plugin_kind='mcp',
       category='developer-tools',
       display_name='AgentSam Remote Control',
       short_name='Remote Control',
       description='MCP transport for the AgentSam tools and capabilities authorized to the connected account.',
       mention_aliases_json='["@agentsam-rc"]',
       transport='remote_jsonrpc',
       auth_type='oauth',
       composer_visible=0,
       settings_visible=1,
       sort_priority=5,
       health_strategy='mcp_ping',
       config_json='{"scope_source":"agentsam_capabilities","tool_source":"v_agentsam_tools_runtime","default_scope_policy":"active_non_mutating_capabilities"}',
       metadata_json='{"first_party":true,"standard_mcp":true,"identity_mode":"oauth_state_bound","connect_label":"Connect AgentSam"}',
       updated_at=unixepoch()
 WHERE plugin_key='agentsam-rc';

-- Do not seed capabilities or executable tools from this integration migration.
-- The endpoint projects the active capability and tool registries at request time.

UPDATE agentsam_plugins
   SET capabilities_json=(
         SELECT json_group_array(capability_key)
         FROM (SELECT DISTINCT tc.capability_key
               FROM agentsam_tool_capabilities tc
               JOIN agentsam_tools t ON t.id=tc.tool_id
               JOIN agentsam_capabilities c ON c.capability_key=tc.capability_key AND c.is_active=1
               WHERE t.plugin_key='agentsam-rc' AND t.is_active=1 AND t.oauth_visible=1
               ORDER BY tc.capability_key)
       ),
       tool_lanes_json=(
         SELECT json_group_array(lane)
         FROM (SELECT DISTINCT CASE WHEN instr(domain,'.')>0 THEN substr(domain,1,instr(domain,'.')-1) ELSE domain END AS lane
               FROM agentsam_tools WHERE plugin_key='agentsam-rc' AND is_active=1 AND oauth_visible=1
               ORDER BY lane)
       ),
       updated_at=unixepoch()
 WHERE plugin_key='agentsam-rc';
