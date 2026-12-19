-- agentsam-engine: d1
-- AgentSamRC machine-management tools. Reuse the existing terminal instance,
-- connection, enrollment and credential registries; no parallel device system.
-- These tools become executable through terminal-runtime-host.js handlers.

INSERT OR IGNORE INTO agentsam_tools (
  tool_name, display_name, tool_category, handler_type, description,
  input_schema, output_schema, handler_config, intent_tags, modes_json,
  risk_level, requires_approval, requires_confirmation, is_active,
  is_global, tool_key, capability_key, handler_key, task_type, domain,
  capability_tier, oauth_visible, dispatch_target, connector_visible,
  connector_access_class, sort_priority, created_at, updated_at
) VALUES
('agentsam_rc_machines_list','List AgentSam machines','terminal.machine','terminal','List account-owned AgentSam machines, their connection state, runtime, platform and health. Does not expose credentials.',
 json_object('type','object','properties',json_object(),'additionalProperties',json('false')),
 json_object('type','object'), '{}','["agentsamrc","machines","devices","remote-control"]','["agent","plan","debug","multitask","ask"]','low',0,0,1,1,'agentsam.rc.machines.list','terminal.read','terminal.machine.list','tool_use','terminal','common',1,'internal',1,'read',10,unixepoch(),unixepoch()),
('agentsam_rc_machine_pair','Pair an AgentSam machine','terminal.machine','terminal','Create a one-time enrollment code for a new machine, or attach the AgentSam daemon transport to an existing machine by supplying instance_id. Existing machine identity is preserved. The code is shown once and expires after ten minutes.',
 json_object('type','object','properties',json_object('name',json_object('type','string','maxLength',80),'instance_id',json_object('type','string','description','Existing terminal_instances.id to attach another runtime transport to the same physical machine.'),'execution_lane',json_object('type','string','enum',json_array('local','remote')),'substrate',json_object('type','string','enum',json_array('host','vm','container'))),'required',json_array('name','execution_lane','substrate'),'additionalProperties',json('false')),
 json_object('type','object','properties',json_object('instanceId',json_object('type','string'),'connectionId',json_object('type','string'),'name',json_object('type','string'),'code',json_object('type','string'),'expiresAt',json_object('type','integer'))), '{}','["agentsamrc","pairing","enrollment","machines"]','["agent","plan","debug"]','high',1,1,1,1,'agentsam.rc.machine.pair','terminal.manage','terminal.machine.pair','tool_use','terminal','common',1,'internal',1,'write',11,unixepoch(),unixepoch()),
('agentsam_rc_machine_update','Update an AgentSam machine','terminal.machine','terminal','Update the display name, local or remote execution lane, active state, default selection, priority or endpoint of an account-owned machine connection.',
 json_object('type','object','properties',json_object('connection_id',json_object('type','string'),'name',json_object('type','string','maxLength',80),'execution_lane',json_object('type','string','enum',json_array('local','remote')),'is_active',json_object('type','boolean'),'is_default',json_object('type','boolean'),'priority',json_object('type','integer','minimum',0,'maximum',1000),'endpoint_url',json_object('type','string')),'required',json_array('connection_id'),'additionalProperties',json('false')),
 json_object('type','object'), '{}','["agentsamrc","machines","connections","configuration"]','["agent","plan","debug"]','medium',1,0,1,1,'agentsam.rc.machine.update','terminal.manage','terminal.machine.update','tool_use','terminal','common',1,'internal',1,'write',12,unixepoch(),unixepoch()),
('agentsam_rc_machine_rotate','Rotate AgentSam machine credentials','terminal.machine','terminal','Issue a replacement one-time pairing code without interrupting the current machine; replace credentials only after successful redemption.',
 json_object('type','object','properties',json_object('connection_id',json_object('type','string')),'required',json_array('connection_id'),'additionalProperties',json('false')),
 json_object('type','object'), '{}','["agentsamrc","machines","credentials","rotate"]','["agent","plan","debug"]','high',1,1,1,1,'agentsam.rc.machine.rotate','terminal.manage','terminal.machine.rotate','tool_use','terminal','common',1,'internal',1,'write',13,unixepoch(),unixepoch()),
('agentsam_rc_machine_revoke','Revoke AgentSam machine credentials','terminal.machine','terminal','Revoke active runtime credentials and disable remote execution for the selected machine connection.',
 json_object('type','object','properties',json_object('connection_id',json_object('type','string')),'required',json_array('connection_id'),'additionalProperties',json('false')),
 json_object('type','object'), '{}','["agentsamrc","machines","credentials","revoke"]','["agent","plan","debug"]','high',1,1,1,1,'agentsam.rc.machine.revoke','terminal.manage','terminal.machine.revoke','tool_use','terminal','common',1,'internal',1,'write',14,unixepoch(),unixepoch()),
('agentsam_rc_machine_remove','Remove an AgentSam machine','terminal.machine','terminal','Remove the selected machine registration and its owned connection credentials. This is destructive and requires confirmation.',
 json_object('type','object','properties',json_object('connection_id',json_object('type','string')),'required',json_array('connection_id'),'additionalProperties',json('false')),
 json_object('type','object'), '{}','["agentsamrc","machines","remove","delete"]','["agent","plan","debug"]','high',1,1,1,1,'agentsam.rc.machine.remove','terminal.manage','terminal.machine.remove','tool_use','terminal','common',1,'internal',1,'write',15,unixepoch(),unixepoch()),
('agentsam_rc_machine_tunnel','Configure an AgentSam machine tunnel','terminal.machine','terminal','Set or clear the public HTTPS tunnel endpoint for an account-owned machine connection.',
 json_object('type','object','properties',json_object('connection_id',json_object('type','string'),'provider',json_object('type','string'),'public_url',json_object('type','string')),'required',json_array('connection_id'),'additionalProperties',json('false')),
 json_object('type','object'), '{}','["agentsamrc","machines","tunnel","network"]','["agent","plan","debug"]','high',1,1,1,1,'agentsam.rc.machine.tunnel','terminal.manage','terminal.machine.tunnel','tool_use','terminal','common',1,'internal',1,'write',16,unixepoch(),unixepoch());

INSERT OR IGNORE INTO agentsam_tool_capabilities
  (tool_id, capability_key, requirement_type, is_primary, operations_json, created_at)
SELECT id, capability_key, 'required', 1, json_array(tool_key, handler_key), unixepoch()
  FROM agentsam_tools
 WHERE tool_key IN (
  'agentsam.rc.machines.list','agentsam.rc.machine.pair','agentsam.rc.machine.update',
  'agentsam.rc.machine.rotate','agentsam.rc.machine.revoke','agentsam.rc.machine.remove',
  'agentsam.rc.machine.tunnel'
 );

INSERT OR REPLACE INTO agentsam_tool_policy (
  tool_id,risk_level,requires_approval,requires_confirmation,dispatch_target,
  oauth_visible,sort_priority,connector_visible,connector_priority,connector_access_class,updated_at
)
SELECT id,risk_level,requires_approval,requires_confirmation,'internal',1,sort_priority,1,sort_priority,
       CASE WHEN capability_key='terminal.read' THEN 'read' ELSE 'write' END,unixepoch()
  FROM agentsam_tools
 WHERE tool_key IN (
  'agentsam.rc.machines.list','agentsam.rc.machine.pair','agentsam.rc.machine.update',
  'agentsam.rc.machine.rotate','agentsam.rc.machine.revoke','agentsam.rc.machine.remove',
  'agentsam.rc.machine.tunnel'
 );

-- Associate the seven AgentSamRC operations with its dedicated plugin identity.
-- They remain in the single canonical agentsam_tools registry.
UPDATE agentsam_tools
   SET plugin_key='agentsam-rc',
       plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc'),
       updated_at=unixepoch(),
       updated_at_unix=unixepoch()
 WHERE tool_key IN (
  'agentsam.rc.machines.list','agentsam.rc.machine.pair','agentsam.rc.machine.update',
  'agentsam.rc.machine.rotate','agentsam.rc.machine.revoke','agentsam.rc.machine.remove',
  'agentsam.rc.machine.tunnel'
 );

-- Reuse the four existing canonical terminal tools; do not create RC copies.
-- Their ownership association makes them visible through this MCP transport
-- while the tool definitions and handlers remain global in agentsam_tools.
UPDATE agentsam_tools
   SET plugin_key='agentsam-rc',
       plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc'),
       updated_at=unixepoch(),
       updated_at_unix=unixepoch()
 WHERE tool_key IN (
  'agentsam_terminal_local','agentsam_terminal_remote','agentsam_terminal_sandbox','agentsam_terminal_output_get'
 );

-- Remote shell execution is always approval-gated. Output retrieval remains read-only.
UPDATE agentsam_tools
   SET risk_level='high',requires_approval=1,connector_access_class='write',updated_at=unixepoch(),updated_at_unix=unixepoch()
 WHERE tool_key IN ('agentsam_terminal_local','agentsam_terminal_remote','agentsam_terminal_sandbox');

UPDATE agentsam_tool_policy
   SET risk_level='high',requires_approval=1,connector_access_class='write',updated_at=unixepoch()
 WHERE tool_id IN (
  SELECT id FROM agentsam_tools WHERE tool_key IN ('agentsam_terminal_local','agentsam_terminal_remote','agentsam_terminal_sandbox')
 );

-- Do not globally enable this plugin. The account enables it only after the
-- owner completes the AgentSamRC OAuth consent and token exchange.

-- Clear expired, unconsumed AgentSamRC authorization attempts; preserve live flows.
DELETE FROM agentsam_plugin_oauth_states
 WHERE plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc')
   AND consumed_at IS NULL AND expires_at<unixepoch();

-- Installing AgentSamRC grants visibility to its machine tools, while every
-- mutating operation still requires a separate human approval at execution.
INSERT OR IGNORE INTO agentsam_mcp_allowlist
  (id,user_id,workspace_id,tool_key,agentsam_tools_id,notes,is_allowed,requires_approval,preference,granted_by)
SELECT 'grant_' || lower(hex(randomblob(12))),installation.account_id,'',tool.tool_key,tool.id,
       'agentsam-rc-initial-access-v1',1,tool.requires_approval,'allow',installation.account_id
  FROM agentsam_plugin_installations installation
  JOIN agentsam_plugins plugin ON plugin.id=installation.plugin_id AND plugin.plugin_key='agentsam-rc'
  JOIN agentsam_tools tool ON tool.plugin_key='agentsam-rc' AND tool.is_active=1
 WHERE installation.instance_key='catalog-v1'
   AND COALESCE(CASE WHEN json_valid(installation.config_json)
                     THEN json_extract(installation.config_json,'$.user_disabled') END,0)=0
ON CONFLICT(user_id,workspace_id,tool_key) DO NOTHING;

-- Keep the catalog's summary aligned with the actual first-party tool set:
-- AgentSamRC-owned tools only; unrelated global and provider tools stay out of this transport.
UPDATE agentsam_plugins
   SET config_json=json_set(
         CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,
         '$.scope_source','agentsam_tool_capabilities',
         '$.tool_source','v_agentsam_tools_runtime'
       ),
       capabilities_json=(
         SELECT json_group_array(capability_key)
           FROM (SELECT DISTINCT tc.capability_key
                   FROM agentsam_tool_capabilities tc
                   JOIN agentsam_tools tool ON tool.id=tc.tool_id
                   JOIN agentsam_capabilities capability
                     ON capability.capability_key=tc.capability_key AND capability.is_active=1
                  WHERE tool.is_active=1 AND tool.oauth_visible=1
                    AND tool.plugin_key='agentsam-rc'
                    AND tool.plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc')
                  ORDER BY tc.capability_key)
       ),
       tool_lanes_json=(
         SELECT json_group_array(lane)
           FROM (SELECT DISTINCT CASE WHEN instr(domain,'.')>0
                                      THEN substr(domain,1,instr(domain,'.')-1) ELSE domain END AS lane
                   FROM agentsam_tools
                  WHERE is_active=1 AND plugin_key='agentsam-rc'
                    AND plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc')
                  ORDER BY lane)
       ),
       updated_at=unixepoch()
 WHERE plugin_key='agentsam-rc';
