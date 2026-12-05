-- Resend has a live typed tool; expose the matching lane in the canonical plugin catalog.
UPDATE agentsam_plugins
   SET tool_lanes_json = '["typed"]',
       updated_at = unixepoch()
 WHERE plugin_key = 'resend'
   AND (tool_lanes_json IS NULL OR tool_lanes_json = '[]')
   AND EXISTS (
     SELECT 1 FROM agentsam_tools t
     WHERE t.plugin_id = agentsam_plugins.id AND t.is_active = 1
   );

INSERT INTO d1_migrations (name)
SELECT '1442_resend_plugin_tool_lane.sql'
WHERE NOT EXISTS (
  SELECT 1 FROM d1_migrations WHERE name = '1442_resend_plugin_tool_lane.sql'
);
