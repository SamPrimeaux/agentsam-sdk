-- agentsam-engine: d1
-- 1430_agentsam_remote_control_registry copied a plugin key into plugin_id
-- for any in-flight OAuth state. The column stores agentsam_plugins.id.
-- Repair only that exact legacy value; preserve account, state hash and verifier.
UPDATE agentsam_plugin_oauth_states
   SET plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc' LIMIT 1)
 WHERE plugin_id='agentsam-rc'
   AND EXISTS (SELECT 1 FROM agentsam_plugins WHERE plugin_key='agentsam-rc');
