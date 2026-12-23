-- agentsam-engine: d1
-- 1494: Installable Apple container integration, mirroring the Docker
-- native plugin (1370). Actions run through the paired machine daemon
-- (agentsamd container.* adapter); installing never grants host access,
-- starts the container service, or claims the engine is ready — health
-- is the daemon's own substrate status, checked on the provider card.
INSERT OR IGNORE INTO agentsam_plugins (
  plugin_key, family_key, provider_key, plugin_kind, category,
  display_name, short_name, description, transport, auth_type,
  capabilities_json, tool_lanes_json, metadata_json,
  sort_priority, composer_visible, settings_visible, health_strategy
) VALUES (
  'agentsam-apple-container', 'connections', 'apple_container', 'native', 'developer-tools',
  'Apple container', 'Apple container',
  'Run sandbox containers on your own Mac with Apple container: check health, create a sandbox, connect a terminal, view logs, stop and delete — through your paired machine daemon. Runs on your own resources, no cloud per-use charge.',
  'native', 'bridge',
  '["apple_container.health","apple_container.sandbox.create","apple_container.terminal.connect","apple_container.logs.read","apple_container.lifecycle.manage"]',
  '["local"]',
  '{"app":{"nav":{"label":"Apple container","href":"/settings/runtime","icon":"container"},"surfaces":["side-stage"],"skills":[]},"side_stage":{"version":1,"id":"apple-container","renderer":"workspace","icon":"box","default_visible":false},"setup":{"requires":"authorized_host","credentials":"host_only","oauth":false,"host":"macOS 26 or later on Apple silicon, Apple container tool installed"}}',
  66, 0, 1, 'adapter'
);
-- No account-wide automatic installation or enabled status. A new customer
-- explicitly installs it; engine readiness is proven per machine, not here.
