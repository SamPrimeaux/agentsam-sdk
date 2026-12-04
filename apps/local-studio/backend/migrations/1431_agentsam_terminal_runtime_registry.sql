-- agentsam-engine: d1
-- Terminal execution tools are projections of the account-owned runtime registry.
-- Provider identity, machine IDs, credentials, image names and runtime services are
-- selected from registered connections at execution time, never seeded here.

INSERT OR IGNORE INTO agentsam_capabilities (
  capability_key, domain, verb, description, is_mutating, is_active
) VALUES (
  'terminal.read', 'terminal', 'read',
  'Read execution job status and retained terminal output.', 0, 1
);

UPDATE agentsam_tools
   SET handler_type = 'terminal',
       handler_key = 'terminal.execute',
       dispatch_target = 'internal',
       handler_config = json_object(
         'runtime_contract', 'agentsam.runtime.v1',
         'execution_lane', 'local',
         'connection_source', 'account_registry',
         'connection_selection', 'account_default',
         'allow_connection_override', json('true')
       ),
       description = 'Run a command on the account-selected local machine connection.',
       connector_access_class = 'write',
       risk_level = 'high',
       is_degraded = 0,
       input_schema = json_object(
         'type', 'object',
         'properties', json_object(
           'command', json_object('type', 'string', 'minLength', 1, 'description', 'Command to run on the selected machine.'),
           'cwd', json_object('type', 'string', 'description', 'Optional working directory on the selected machine.'),
           'timeout_ms', json_object('type', 'integer', 'minimum', 1, 'maximum', 1800000),
           'connection_id', json_object('type', 'string', 'description', 'Optional account-owned connection ID. Defaults to the account-selected local connection.')
         ),
         'required', json_array('command'),
         'additionalProperties', json('false')
       ),
       output_schema = json_object(
         'type', 'object',
         'properties', json_object(
           'job_id', json_object('type', 'string'),
           'connection_id', json_object('type', 'string'),
           'connection_name', json_object('type', 'string'),
           'runtime_adapter', json_object('type', 'string'),
           'exit_code', json_object('type', 'integer'),
           'stdout', json_object('type', 'string'),
           'stderr', json_object('type', 'string'),
           'timed_out', json_object('type', 'boolean'),
           'duration_ms', json_object('type', 'integer'),
           'output_ref', json_object('type', 'string')
         )
       )
 WHERE tool_key = 'agentsam_terminal_local';

UPDATE agentsam_tools
   SET handler_type = 'terminal',
       handler_key = 'terminal.execute',
       dispatch_target = 'internal',
       handler_config = json_object(
         'runtime_contract', 'agentsam.runtime.v1',
         'execution_lane', 'remote',
         'connection_source', 'account_registry',
         'connection_selection', 'account_default',
         'allow_connection_override', json('true')
       ),
       description = 'Run a command on the account-selected remote machine connection.',
       connector_access_class = 'write',
       risk_level = 'high',
       is_degraded = 0,
       input_schema = json_object(
         'type', 'object',
         'properties', json_object(
           'command', json_object('type', 'string', 'minLength', 1, 'description', 'Command to run on the selected remote machine.'),
           'cwd', json_object('type', 'string', 'description', 'Optional working directory on the selected machine.'),
           'timeout_ms', json_object('type', 'integer', 'minimum', 1, 'maximum', 1800000),
           'connection_id', json_object('type', 'string', 'description', 'Optional account-owned connection ID. Defaults to the account-selected remote connection.')
         ),
         'required', json_array('command'),
         'additionalProperties', json('false')
       ),
       output_schema = json_object(
         'type', 'object',
         'properties', json_object(
           'job_id', json_object('type', 'string'),
           'connection_id', json_object('type', 'string'),
           'connection_name', json_object('type', 'string'),
           'runtime_adapter', json_object('type', 'string'),
           'exit_code', json_object('type', 'integer'),
           'stdout', json_object('type', 'string'),
           'stderr', json_object('type', 'string'),
           'timed_out', json_object('type', 'boolean'),
           'duration_ms', json_object('type', 'integer'),
           'output_ref', json_object('type', 'string')
         )
       )
 WHERE tool_key = 'agentsam_terminal_remote';

UPDATE agentsam_tools
   SET handler_type = 'terminal',
       handler_key = 'terminal.execute',
       dispatch_target = 'internal',
       handler_config = json_object(
         'runtime_contract', 'agentsam.runtime.v1',
         'execution_lane', 'sandbox',
         'connection_source', 'account_registry',
         'connection_selection', 'account_default',
         'allow_connection_override', json('true')
       ),
       description = 'Run a command in the account-selected sandbox connection.',
       connector_access_class = 'write',
       risk_level = 'high',
       is_degraded = 0,
       input_schema = json_object(
         'type', 'object',
         'properties', json_object(
           'command', json_object('type', 'string', 'minLength', 1, 'description', 'Command to run in the selected sandbox.'),
           'cwd', json_object('type', 'string', 'description', 'Optional working directory in the sandbox.'),
           'timeout_ms', json_object('type', 'integer', 'minimum', 1, 'maximum', 1800000),
           'connection_id', json_object('type', 'string', 'description', 'Optional account-owned connection ID. Defaults to the account-selected sandbox connection.')
         ),
         'required', json_array('command'),
         'additionalProperties', json('false')
       ),
       output_schema = json_object(
         'type', 'object',
         'properties', json_object(
           'job_id', json_object('type', 'string'),
           'connection_id', json_object('type', 'string'),
           'connection_name', json_object('type', 'string'),
           'runtime_adapter', json_object('type', 'string'),
           'exit_code', json_object('type', 'integer'),
           'stdout', json_object('type', 'string'),
           'stderr', json_object('type', 'string'),
           'timed_out', json_object('type', 'boolean'),
           'duration_ms', json_object('type', 'integer'),
           'output_ref', json_object('type', 'string')
         )
       )
 WHERE tool_key = 'agentsam_terminal_sandbox';

UPDATE agentsam_tools
   SET handler_type = 'terminal',
       handler_key = 'terminal.output.get',
       dispatch_target = 'internal',
       handler_config = json_object(
         'runtime_contract', 'agentsam.terminal-output.v1',
         'job_source', 'account_terminal_jobs'
       ),
       capability_key = 'terminal.read',
       description = 'Retrieve the status and retained output for an account-owned terminal job.',
       connector_access_class = 'read',
       risk_level = 'low',
       is_degraded = 0,
       input_schema = json_object(
         'type', 'object',
         'properties', json_object(
           'job_id', json_object('type', 'string', 'minLength', 12, 'description', 'Account-owned terminal job ID.')
         ),
         'required', json_array('job_id'),
         'additionalProperties', json('false')
       ),
       output_schema = json_object(
         'type', 'object',
         'properties', json_object(
           'id', json_object('type', 'string'),
           'status', json_object('type', 'string'),
           'exit_code', json_object('type', 'integer'),
           'output_available', json_object('type', 'boolean'),
           'output', json_object('type', 'object')
         )
       )
 WHERE tool_key = 'agentsam_terminal_output_get';

INSERT OR IGNORE INTO agentsam_tool_capabilities (
  tool_id, capability_key, requirement_type, is_primary
)
SELECT id, 'terminal.read', 'required', 1
  FROM agentsam_tools
 WHERE tool_key = 'agentsam_terminal_output_get';
