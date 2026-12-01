-- agentsam-engine: d1
-- Plugin definitions are the catalog authority (DB-driven; no env-var catalog).
-- First-party catalog plugins carry their published permission allow-list and
-- service-binding routing in config_json, so connecting needs no remote catalog fetch.
-- Ownership of account-added MCP servers is agentsam_plugin_installations.account_id;
-- no column is added to the shared definition table.

UPDATE agentsam_plugins SET config_json = json_patch(config_json, '{"oauth_resource":"https://plugins.inneranimalmedia.com/mcp","oauth_scopes":["campaign:brief:write","campaign:concept:write","campaign:read"],"read_only_scopes":["campaign:read"],"tool_permissions":[{"id":"campaign.brief.draft","title":"Draft campaign brief","scopes":["campaign:read"],"read_only":true,"requires_approval":false},{"id":"campaign.brief.save","title":"Save campaign brief","scopes":["campaign:brief:write"],"read_only":false,"requires_approval":true},{"id":"campaign.concept.evaluate","title":"Evaluate campaign concept","scopes":["campaign:read"],"read_only":true,"requires_approval":false},{"id":"campaign.concept.save","title":"Save campaign concept","scopes":["campaign:concept:write"],"read_only":false,"requires_approval":true},{"id":"campaign.concepts.rank","title":"Rank campaign concepts","scopes":["campaign:read"],"read_only":true,"requires_approval":false},{"id":"campaign.get_context","title":"Get campaign context","scopes":["campaign:read"],"read_only":true,"requires_approval":false},{"id":"campaign.plan","title":"Build campaign plan","scopes":["campaign:read"],"read_only":true,"requires_approval":false}]}'),
  updated_at = unixepoch()
WHERE plugin_key = 'agentsam-campaign';

UPDATE agentsam_plugins SET config_json = json_patch(config_json, '{"oauth_resource":"https://plugins.inneranimalmedia.com/mcp","oauth_scopes":["brand:assets:read","brand:contract:read","brand:contract:write","brand:read"],"read_only_scopes":["brand:assets:read","brand:contract:read","brand:read"],"tool_permissions":[{"id":"brand.asset.inspect","title":"Inspect brand asset","scopes":["brand:assets:read"],"read_only":true,"requires_approval":false},{"id":"brand.assets.list","title":"List brand assets","scopes":["brand:assets:read"],"read_only":true,"requires_approval":false},{"id":"brand.consistency.evaluate","title":"Evaluate brand consistency","scopes":["brand:read","brand:contract:read"],"read_only":true,"requires_approval":false},{"id":"brand.contract.draft","title":"Draft brand contract","scopes":["brand:read","brand:contract:read"],"read_only":true,"requires_approval":false},{"id":"brand.contract.save","title":"Save approved BrandContract","scopes":["brand:contract:write"],"read_only":false,"requires_approval":true},{"id":"brand.get_context","title":"Get brand context","scopes":["brand:read"],"read_only":true,"requires_approval":false},{"id":"brand.inspect","title":"Inspect brand","scopes":["brand:read","brand:assets:read"],"read_only":true,"requires_approval":false},{"id":"brand.plan","title":"Build brand plan","scopes":["brand:read","brand:contract:read"],"read_only":true,"requires_approval":false},{"id":"brand.usage.find","title":"Find brand usage","scopes":["brand:read","brand:assets:read"],"read_only":true,"requires_approval":false}]}'),
  updated_at = unixepoch()
WHERE plugin_key = 'agentsam-brand';

UPDATE agentsam_plugins SET config_json = json_patch(config_json, '{"oauth_resource":"https://plugins.inneranimalmedia.com/mcp","oauth_scopes":["sales:read"],"read_only_scopes":["sales:read"],"tool_permissions":[{"id":"sales.get_context","title":"Get sales context","scopes":["sales:read"],"read_only":true,"requires_approval":false},{"id":"sales.get_workflow","title":"Get sales workflow","scopes":["sales:read"],"read_only":true,"requires_approval":false}]}'),
  updated_at = unixepoch()
WHERE plugin_key = 'agentsam-sales';

-- Service-binding routing is declared on the platform definition (no env catalog).
UPDATE agentsam_plugins
SET config_json = json_patch(COALESCE(config_json,'{}'), '{"service_binding":"PLUGIN_CATALOG"}')
WHERE plugin_key IN ('agentsam-campaign','agentsam-brand','agentsam-sales');
