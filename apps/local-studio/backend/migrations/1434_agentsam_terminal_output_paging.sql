-- agentsam-engine: d1
-- Terminal output is stored as encrypted ARTIFACTS objects and returned in bounded pages.
-- This changes only existing registered tool contracts; no new table is required.

UPDATE agentsam_tools
   SET description = CASE tool_key
         WHEN 'agentsam_terminal_local' THEN 'Run a command on the account-selected local machine. The response includes bounded stdout/stderr excerpts; use agentsam_terminal_output_get with job_id to read more. Full output expires after three days.'
         WHEN 'agentsam_terminal_remote' THEN 'Run a command on the account-selected remote machine. The response includes bounded stdout/stderr excerpts; use agentsam_terminal_output_get with job_id to read more. Full output expires after three days.'
         WHEN 'agentsam_terminal_sandbox' THEN 'Run a command in the account-selected sandbox. The response includes bounded stdout/stderr excerpts; use agentsam_terminal_output_get with job_id to read more. Full output expires after three days.'
         ELSE description
       END,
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
           'stdout_truncated', json_object('type', 'boolean'),
           'stderr_truncated', json_object('type', 'boolean'),
           'output_available', json_object('type', 'boolean'),
           'output_retention_days', json_object('type', 'integer'),
           'output_warning', json_object('type', 'string'),
           'timed_out', json_object('type', 'boolean'),
           'duration_ms', json_object('type', 'integer')
         )
       ),
       updated_at = unixepoch()
 WHERE tool_key IN (
   'agentsam_terminal_local',
   'agentsam_terminal_remote',
   'agentsam_terminal_sandbox'
 );

UPDATE agentsam_tools
   SET description = 'Read a bounded page of retained stdout or stderr for an account-owned terminal job. Use next_offset to continue.',
       input_schema = json_object(
         'type', 'object',
         'properties', json_object(
           'job_id', json_object('type', 'string', 'minLength', 12, 'description', 'Account-owned terminal job ID.'),
           'stream', json_object('type', 'string', 'enum', json_array('stdout', 'stderr'), 'default', 'stdout', 'description', 'Output stream to read.'),
           'offset', json_object('type', 'integer', 'minimum', 0, 'default', 0, 'description', 'Character offset returned by the previous page.'),
           'limit', json_object('type', 'integer', 'minimum', 1, 'maximum', 16000, 'default', 12000, 'description', 'Maximum characters to return in this page.')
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
           'connection_id', json_object('type', 'string'),
           'instance_id', json_object('type', 'string'),
           'runtime_run_id', json_object('type', 'string'),
           'failure_code', json_object('type', 'string'),
           'cwd', json_object('type', 'string'),
           'timeout_ms', json_object('type', 'integer'),
           'created_at', json_object('type', 'integer'),
           'started_at', json_object('type', 'integer'),
           'finished_at', json_object('type', 'integer'),
           'output_available', json_object('type', 'boolean'),
           'output_expired', json_object('type', 'boolean'),
           'output_legacy', json_object('type', 'boolean'),
           'stream', json_object('type', 'string'),
           'offset', json_object('type', 'integer'),
           'next_offset', json_object('type', 'integer'),
           'total_chars', json_object('type', 'integer'),
           'has_more', json_object('type', 'boolean'),
           'text', json_object('type', 'string')
         )
       ),
       updated_at = unixepoch()
 WHERE tool_key = 'agentsam_terminal_output_get';
