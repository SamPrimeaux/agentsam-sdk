-- agentsam-engine: d1
-- 1496: One Apple container plugin. 1494 created agentsam-apple-container
-- beside the pre-existing built-in apple-container (which holds the icon,
-- composer visibility and Sam's installation). Canonical = apple-container.
-- Merge 1494's actions/metadata/guided-setup into it, repoint references,
-- delete the duplicate. Idempotent; safe on fresh installs (1494 then 1496).
UPDATE agentsam_plugins SET
  provider_key='apple_container',
  display_name='Apple container',
  category='developer-tools',
  short_name=COALESCE(short_name,'Apple container'),
  description='Run sandbox containers on your own Mac with Apple container: guided setup detects the tool, installs with your consent, and starts the service through your paired machine daemon — then health, create, terminal, logs, stop and delete. Your resources, no cloud per-use charge, no CLI homework.',
  capabilities_json='["container.read","container.manage","container.execute","apple_container.health","apple_container.setup","apple_container.sandbox.create","apple_container.terminal.connect","apple_container.logs.read","apple_container.lifecycle.manage"]',
  tool_lanes_json='["local","terminal"]',
  config_json=json_patch(COALESCE(config_json,'{}'),'{"service_name":"apple_container","runtime_adapter":"agentsamd","tools":"shared container.* tools owned by agentsam-rc"}'),
  metadata_json=json_patch(COALESCE(metadata_json,'{}'),'{"app":{"nav":{"label":"Apple container","href":"/settings/runtime","icon":"container"},"surfaces":["side-stage"],"skills":[]},"side_stage":{"version":1,"id":"apple-container","renderer":"workspace","icon":"box","default_visible":false},"setup":{"requires":"authorized_host","credentials":"host_only","oauth":false,"host":"macOS 26 or later on Apple silicon","guided":true,"detect":"daemon container.list provider status","install":"in-app guided consent; official Apple installer, never CLI homework","start":"daemon container.start scope=provider with consent"}}'),
  health_strategy='adapter',
  updated_at=unixepoch()
WHERE plugin_key='apple-container';
DELETE FROM agentsam_plugin_installations
 WHERE plugin_id IN (SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-apple-container')
   AND EXISTS (SELECT 1 FROM agentsam_plugin_installations c
     JOIN agentsam_plugins p ON p.id=c.plugin_id AND p.plugin_key='apple-container'
     WHERE c.account_id=agentsam_plugin_installations.account_id
       AND c.instance_key=agentsam_plugin_installations.instance_key);
UPDATE agentsam_plugin_installations SET plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='apple-container')
 WHERE plugin_id IN (SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-apple-container');
UPDATE agentsam_plugin_oauth_grants SET plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='apple-container')
 WHERE plugin_id IN (SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-apple-container');
UPDATE agentsam_plugin_oauth_states SET plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='apple-container')
 WHERE plugin_id IN (SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-apple-container');
UPDATE agentsam_tools SET plugin_key='apple-container' WHERE plugin_key='agentsam-apple-container';
DELETE FROM agentsam_plugins WHERE plugin_key='agentsam-apple-container'
  AND EXISTS (SELECT 1 FROM agentsam_plugins WHERE plugin_key='apple-container');
