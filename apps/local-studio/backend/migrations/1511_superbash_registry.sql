-- agentsam-engine: d1
-- Register the Superbash projection without granting a new permission or
-- enabling an unverified runtime. Activate only after the compatible Worker is live.
INSERT OR IGNORE INTO agentsam_tools (
  id,tool_name,display_name,tool_category,handler_type,description,
  input_schema,output_schema,handler_config,intent_tags,modes_json,
  risk_level,requires_approval,requires_confirmation,is_active,is_global,
  tool_key,capability_key,handler_key,task_type,domain,capability_tier,
  oauth_visible,dispatch_target,connector_visible,connector_access_class,
  sort_priority,plugin_key,plugin_id,created_at,updated_at,updated_at_unix
)
SELECT 'ast_sam_superbash','sam_superbash','Superbash','terminal','terminal',
  'Compose installed commands in an explicitly selected POSIX runtime. Uses terminal.execute, retained output, and account policy. No sandbox guarantee.',
  json_object('type','object','properties',json_object(
    'connection_id',json_object('type','string','minLength',1),
    'cwd',json_object('type','string','minLength',1,'maxLength',4096),
    'script',json_object('type','string','minLength',1,'maxLength',20000),
    'timeout_ms',json_object('type','integer','minimum',1,'maximum',7200000,'default',1800000)
  ),'required',json_array('connection_id','cwd','script'),'additionalProperties',json('false')),
  json_object('type','object','properties',json_object(
    'operation',json_object('type','string','enum',json_array('sam.superbash')),
    'script_sha256',json_object('type','string','minLength',64,'maxLength',64),
    'status',json_object('type','string','enum',json_array('completed','failed','timed_out')),
    'ok',json_object('type','boolean'),
    'job_id',json_object('type','string'),
    'connection_id',json_object('type','string'),
    'exit_code',json_object('type',json_array('integer','null')),
    'timed_out',json_object('type','boolean'),
    'output_available',json_object('type','boolean')
  ),'required',json_array('operation','script_sha256','status','ok','job_id','connection_id')),
  json_object('runtime_contract','agentsam.runtime.v1','connection_source','account_registry',
    'connection_selection','explicit','allow_connection_override',json('true'),'operation','terminal.execute',
    'mcp_name','sam.superbash','script_mode','superbash'),
  '["bash","script","terminal","workflow","eval"]','["agent","plan","debug","multitask","ask"]',
  'high',0,0,0,1,'agentsam.sam.superbash','terminal.execute','terminal.execute','tool_use',
  'terminal','common',1,'internal',1,'write',sort_priority,plugin_key,plugin_id,unixepoch(),unixepoch(),unixepoch()
FROM agentsam_tools
WHERE tool_key='agentsam_terminal_remote' AND plugin_key='agentsam-rc' AND plugin_id IS NOT NULL;

INSERT OR IGNORE INTO agentsam_tool_capabilities
  (tool_id,capability_key,requirement_type,is_primary,operations_json,created_at)
SELECT id,'terminal.execute','required',1,json_array('sam.superbash'),unixepoch()
FROM agentsam_tools WHERE id='ast_sam_superbash' AND tool_key='agentsam.sam.superbash' AND plugin_key='agentsam-rc';

INSERT OR IGNORE INTO agentsam_tool_policy
  (tool_id,risk_level,requires_approval,requires_confirmation,dispatch_target,oauth_visible,
    sort_priority,connector_visible,connector_priority,connector_access_class,updated_at)
SELECT id,'high',0,0,'internal',1,sort_priority,1,sort_priority,'write',unixepoch()
FROM agentsam_tools WHERE id='ast_sam_superbash' AND tool_key='agentsam.sam.superbash' AND plugin_key='agentsam-rc';

-- The existing policy trigger may have populated a default read-only row.
UPDATE agentsam_tool_policy SET connector_access_class='write',connector_visible=1,
  connector_priority=sort_priority,updated_at=unixepoch()
WHERE tool_id IN (SELECT id FROM agentsam_tools WHERE id='ast_sam_superbash'
  AND tool_key='agentsam.sam.superbash' AND plugin_key='agentsam-rc' AND is_active=0);
