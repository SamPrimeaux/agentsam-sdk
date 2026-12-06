-- agentsam-engine: d1
-- Keep the registered pairing tools aligned with the existing terminal lanes.
UPDATE agentsam_tools
   SET input_schema = json_set(
         input_schema,
         '$.properties.execution_lane.enum', json_array('local','remote','sandbox'),
         '$.properties.substrate.enum', json_array('host','vm','container','sandbox'),
         '$.properties.runtime_name', json_object('type','string','pattern','^[a-z0-9]+(-[a-z0-9]+)*$','maxLength',64,
           'description','Optional name of the daemon connection on the selected machine.')
       ),
       updated_at = unixepoch()
 WHERE tool_key = 'agentsam.rc.machine.pair';

UPDATE agentsam_tools
   SET input_schema = json_set(input_schema,
         '$.properties.execution_lane.enum', json_array('local','remote','sandbox')),
       description = 'Update the display name, execution lane, active state, default selection, priority or endpoint of an account-owned daemon connection.',
       updated_at = unixepoch()
 WHERE tool_key = 'agentsam.rc.machine.update';
