-- agentsam-engine: d1
-- Normalize the legacy Fuel N Free Time-specific tool names in place.
-- IDs and tool_key values are preserved so existing history and grants remain valid.
UPDATE agentsam_tools SET
  tool_name = 'completeful_catalog_get',
  display_name = 'Get Completeful catalog product',
  tool_category = 'commerce',
  handler_type = 'integrations',
  handler_key = 'completeful',
  handler_config = '{"family":"completeful","operation":"catalog.read"}',
  input_schema = '{"type":"object","properties":{"product_id":{"type":"string","minLength":1},"include":{"type":"string"}},"required":["product_id"],"additionalProperties":false}',
  output_schema = '{"type":"object"}',
  description = 'Read one product from the connected Completeful catalog mirror.',
  dispatch_target = 'native',
  is_active = 1,
  is_degraded = 0,
  updated_at = unixepoch()
WHERE id = 'ast_cf_catalog_get';

UPDATE agentsam_tools SET
  tool_name = 'completeful_catalog_list',
  display_name = 'List Completeful catalog products',
  tool_category = 'commerce',
  handler_type = 'integrations',
  handler_key = 'completeful',
  handler_config = '{"family":"completeful","operation":"catalog.list"}',
  input_schema = '{"type":"object","properties":{"limit":{"type":"integer","minimum":1,"maximum":200},"offset":{"type":"integer","minimum":0},"search":{"type":"string"},"favorite":{"type":"boolean"},"category":{"type":"string"}},"additionalProperties":false}',
  output_schema = '{"type":"object"}',
  description = 'List products from the connected Completeful catalog mirror.',
  dispatch_target = 'native',
  is_active = 1,
  is_degraded = 0,
  updated_at = unixepoch()
WHERE id = 'ast_cf_catalog_list';

UPDATE agentsam_tools SET
  tool_name = 'completeful_catalog_semantic_search',
  display_name = 'Search Completeful catalog semantically',
  tool_category = 'commerce',
  handler_type = 'integrations',
  handler_key = 'completeful',
  handler_config = '{"family":"completeful","operation":"catalog.search"}',
  input_schema = '{"type":"object","properties":{"q":{"type":"string","minLength":1,"maxLength":200},"limit":{"type":"integer","minimum":1,"maximum":50},"include":{"type":"string"}},"required":["q"],"additionalProperties":false}',
  output_schema = '{"type":"object"}',
  description = 'Find relevant Completeful catalog products using semantic search.',
  dispatch_target = 'native',
  is_active = 1,
  is_degraded = 0,
  updated_at = unixepoch()
WHERE id = 'ast_cf_catalog_semantic_search';

UPDATE agentsam_tools SET
  tool_name = 'completeful_catalog_sync',
  display_name = 'Sync Completeful catalog',
  tool_category = 'commerce',
  handler_type = 'integrations',
  handler_key = 'completeful',
  handler_config = '{"family":"completeful","operation":"catalog.sync"}',
  input_schema = '{"type":"object","properties":{"reset":{"type":"boolean"},"limit":{"type":"integer","minimum":1,"maximum":200},"max_pages":{"type":"integer","minimum":1,"maximum":100},"include":{"type":"string"},"search":{"type":"string"}},"additionalProperties":false}',
  output_schema = '{"type":"object"}',
  description = 'Synchronize a bounded page set from Completeful into the local catalog mirror.',
  dispatch_target = 'native',
  is_active = 1,
  is_degraded = 0,
  updated_at = unixepoch()
WHERE id = 'ast_cf_catalog_sync';

UPDATE agentsam_tools SET
  tool_name = 'completeful_design_create',
  display_name = 'Create Completeful design',
  tool_category = 'commerce',
  handler_type = 'integrations',
  handler_key = 'completeful',
  handler_config = '{"family":"completeful","operation":"design.create"}',
  input_schema = '{"type":"object","properties":{"body":{"type":"object","additionalProperties":true}},"required":["body"],"additionalProperties":false}',
  output_schema = '{"type":"object"}',
  description = 'Create a design through the connected Completeful provider.',
  dispatch_target = 'native',
  is_active = 1,
  is_degraded = 0,
  updated_at = unixepoch()
WHERE id = 'ast_cf_design_create';

UPDATE agentsam_tools SET
  tool_name = 'completeful_order_create',
  display_name = 'Create Completeful order',
  tool_category = 'commerce',
  handler_type = 'integrations',
  handler_key = 'completeful',
  handler_config = '{"family":"completeful","operation":"order.create"}',
  input_schema = '{"type":"object","properties":{"shop_id":{"type":"string","minLength":1},"body":{"type":"object","additionalProperties":true}},"required":["shop_id","body"],"additionalProperties":false}',
  output_schema = '{"type":"object"}',
  description = 'Create an order through Completeful after explicit approval.',
  dispatch_target = 'native',
  is_active = 1,
  is_degraded = 0,
  updated_at = unixepoch()
WHERE id = 'ast_cf_order_create';

UPDATE agentsam_tools SET
  tool_name = 'completeful_order_quote',
  display_name = 'Quote Completeful order',
  tool_category = 'commerce',
  handler_type = 'integrations',
  handler_key = 'completeful',
  handler_config = '{"family":"completeful","operation":"order.quote"}',
  input_schema = '{"type":"object","properties":{"shop_id":{"type":"string","minLength":1},"body":{"type":"object","additionalProperties":true}},"required":["shop_id","body"],"additionalProperties":false}',
  output_schema = '{"type":"object"}',
  description = 'Request a Completeful order quote without creating an order.',
  dispatch_target = 'native',
  is_active = 1,
  is_degraded = 0,
  updated_at = unixepoch()
WHERE id = 'ast_cf_order_quote';

UPDATE agentsam_tools SET
  tool_name = 'completeful_product_publish',
  display_name = 'Publish Completeful product',
  tool_category = 'commerce',
  handler_type = 'integrations',
  handler_key = 'completeful',
  handler_config = '{"family":"completeful","operation":"product.publish"}',
  input_schema = '{"type":"object","properties":{"shop_id":{"type":"string","minLength":1},"product_id":{"type":"string","minLength":1}},"required":["shop_id","product_id"],"additionalProperties":false}',
  output_schema = '{"type":"object"}',
  description = 'Publish a Completeful product after explicit approval.',
  dispatch_target = 'native',
  is_active = 1,
  is_degraded = 0,
  updated_at = unixepoch()
WHERE id = 'ast_cf_product_publish';

UPDATE agentsam_tools SET
  tool_name = 'completeful_product_sync',
  display_name = 'Sync Completeful product',
  tool_category = 'commerce',
  handler_type = 'integrations',
  handler_key = 'completeful',
  handler_config = '{"family":"completeful","operation":"product.sync"}',
  input_schema = '{"type":"object","properties":{"shop_id":{"type":"string","minLength":1},"body":{"type":"object","additionalProperties":true}},"required":["shop_id","body"],"additionalProperties":false}',
  output_schema = '{"type":"object"}',
  description = 'Create or synchronize a product in the selected Completeful shop.',
  dispatch_target = 'native',
  is_active = 1,
  is_degraded = 0,
  updated_at = unixepoch()
WHERE id = 'ast_cf_product_sync';

-- Ensure each provider tool has exactly one primary capability mapping.
INSERT OR IGNORE INTO agentsam_tool_capabilities
  (tool_id, capability_key, requirement_type, is_primary, operations_json, created_at)
VALUES
  ('ast_cf_catalog_get','catalog.read','required',1,'["completeful_catalog_get"]',unixepoch()),
  ('ast_cf_catalog_list','catalog.read','required',1,'["completeful_catalog_list"]',unixepoch()),
  ('ast_cf_catalog_semantic_search','catalog.search','required',1,'["completeful_catalog_semantic_search"]',unixepoch()),
  ('ast_cf_catalog_sync','catalog.sync','required',1,'["completeful_catalog_sync"]',unixepoch()),
  ('ast_cf_design_create','design.create','required',1,'["completeful_design_create"]',unixepoch()),
  ('ast_cf_order_create','order.create','required',1,'["completeful_order_create"]',unixepoch()),
  ('ast_cf_order_quote','order.quote','required',1,'["completeful_order_quote"]',unixepoch()),
  ('ast_cf_product_publish','product.publish','required',1,'["completeful_product_publish"]',unixepoch()),
  ('ast_cf_product_sync','product.sync','required',1,'["completeful_product_sync"]',unixepoch());

UPDATE agentsam_tool_capabilities SET is_primary = 1
 WHERE tool_id IN ('ast_cf_catalog_get','ast_cf_catalog_list','ast_cf_catalog_semantic_search','ast_cf_catalog_sync','ast_cf_design_create','ast_cf_order_create','ast_cf_order_quote','ast_cf_product_publish','ast_cf_product_sync');

-- Keep execution policy and connector exposure aligned with the tool records.
INSERT INTO agentsam_tool_policy
  (tool_id, risk_level, requires_approval, requires_confirmation, dispatch_target, connector_visible, connector_priority, connector_access_class, sort_priority)
VALUES
  ('ast_cf_catalog_get','low',0,0,'native',1,40,'read',40),
  ('ast_cf_catalog_list','low',0,0,'native',1,40,'read',40),
  ('ast_cf_catalog_semantic_search','low',0,0,'native',1,40,'read',40),
  ('ast_cf_catalog_sync','medium',0,0,'native',1,40,'write',40),
  ('ast_cf_design_create','medium',0,0,'native',1,40,'write',40),
  ('ast_cf_order_create','high',1,1,'native',1,40,'write',40),
  ('ast_cf_order_quote','low',0,0,'native',1,40,'read',40),
  ('ast_cf_product_publish','high',1,1,'native',1,40,'write',40),
  ('ast_cf_product_sync','medium',0,0,'native',1,40,'write',40)
ON CONFLICT(tool_id) DO UPDATE SET
  risk_level=excluded.risk_level,
  requires_approval=excluded.requires_approval,
  requires_confirmation=excluded.requires_confirmation,
  dispatch_target=excluded.dispatch_target,
  connector_visible=excluded.connector_visible,
  connector_priority=excluded.connector_priority,
  connector_access_class=excluded.connector_access_class,
  sort_priority=excluded.sort_priority,
  updated_at=unixepoch();


-- Provider webhook signing secrets are generated by the trusted runtime and
-- stored as Vault app_secret credentials. They are never model-authored input.
INSERT OR IGNORE INTO agentsam_capabilities
  (capability_key, domain, verb, description, is_mutating, is_active)
VALUES
  ('webhooks.manage', 'commerce', 'manage',
   'Create and reconcile Completeful provider webhooks using account-owned Vault signing secrets.', 1, 1);

INSERT OR IGNORE INTO agentsam_tools
  (id, tool_name, display_name, tool_category, handler_type, description,
   input_schema, output_schema, handler_config, intent_tags, risk_level,
   requires_approval, requires_confirmation, is_active, is_degraded, sort_priority,
   is_global, tool_key, capability_key, handler_key, domain, dispatch_target,
   connector_visible, connector_priority, connector_access_class, plugin_key, plugin_id)
VALUES
  ('ast_cf_webhook_ensure', 'completeful_webhook_ensure', 'Ensure Completeful webhook', 'commerce', 'integrations',
   'Create or reconcile a Completeful webhook. AgentSam generates and stores its signing secret in the account Vault; the secret is never accepted as tool input.',
   '{"type":"object","properties":{"shop_id":{"type":"string","minLength":1},"url":{"type":"string","format":"uri"},"topic":{"type":"string","enum":["order:created","order:updated","order:sent-to-production","order:cancelled","order:refunded","order:shipment:created","catalog:product:created","catalog:product:updated","catalog:product:price_changed","catalog:product:availability_changed","product:created","product:updated","product:deleted","product:publish:started","product:publish:succeeded","product:publish:failed","shop:disconnected","ping"]}},"required":["shop_id","url","topic"],"additionalProperties":false}',
   '{"type":"object"}',
   '{"family":"completeful","operation":"webhooks.ensure"}',
   '["completeful","commerce","webhooks"]', 'high', 1, 1, 1, 0, 40,
   1, 'completeful_webhook_ensure', 'webhooks.manage', 'completeful', 'commerce', 'native',
   1, 40, 'write', 'completeful', 'plg_completeful');

INSERT OR IGNORE INTO agentsam_tool_capabilities
  (tool_id, capability_key, requirement_type, is_primary, operations_json, created_at)
VALUES
  ('ast_cf_webhook_ensure', 'webhooks.manage', 'required', 1, '["completeful_webhook_ensure"]', unixepoch());

INSERT INTO agentsam_tool_policy
  (tool_id, risk_level, requires_approval, requires_confirmation, dispatch_target, connector_visible, connector_priority, connector_access_class, sort_priority)
VALUES
  ('ast_cf_webhook_ensure', 'high', 1, 1, 'native', 1, 40, 'write', 40)
ON CONFLICT(tool_id) DO UPDATE SET
  risk_level=excluded.risk_level,
  requires_approval=excluded.requires_approval,
  requires_confirmation=excluded.requires_confirmation,
  dispatch_target=excluded.dispatch_target,
  connector_visible=excluded.connector_visible,
  connector_priority=excluded.connector_priority,
  connector_access_class=excluded.connector_access_class,
  sort_priority=excluded.sort_priority,
  updated_at=unixepoch();


INSERT OR IGNORE INTO agentsam_capabilities
  (capability_key, domain, verb, description, is_mutating, is_active)
VALUES
  ('webhooks.read', 'commerce', 'read', 'List account-owned Completeful provider webhook registrations.', 0, 1);

INSERT OR IGNORE INTO agentsam_tools
  (id, tool_name, display_name, tool_category, handler_type, description,
   input_schema, output_schema, handler_config, intent_tags, risk_level,
   requires_approval, requires_confirmation, is_active, is_degraded, sort_priority,
   is_global, tool_key, capability_key, handler_key, domain, dispatch_target,
   connector_visible, connector_priority, connector_access_class, plugin_key, plugin_id)
VALUES
  ('ast_cf_webhook_list', 'completeful_webhook_list', 'List Completeful webhooks', 'commerce', 'integrations',
   'List account-owned Completeful webhook registrations without returning signing secret values or references.',
   '{"type":"object","properties":{"shop_id":{"type":"string"},"topic":{"type":"string"},"status":{"type":"string","enum":["pending","active","disabled","failed","retired"]},"limit":{"type":"integer","minimum":1,"maximum":100}},"additionalProperties":false}',
   '{"type":"object"}',
   '{"family":"completeful","operation":"webhooks.list"}',
   '["completeful","commerce","webhooks","read"]', 'low', 0, 0, 1, 0, 41,
   1, 'completeful_webhook_list', 'webhooks.read', 'completeful', 'commerce', 'native',
   1, 41, 'read', 'completeful', 'plg_completeful');

INSERT OR IGNORE INTO agentsam_tool_capabilities
  (tool_id, capability_key, requirement_type, is_primary, operations_json, created_at)
VALUES
  ('ast_cf_webhook_list', 'webhooks.read', 'required', 1, '["completeful_webhook_list"]', unixepoch());

INSERT INTO agentsam_tool_policy
  (tool_id, risk_level, requires_approval, requires_confirmation, dispatch_target, connector_visible, connector_priority, connector_access_class, sort_priority)
VALUES
  ('ast_cf_webhook_list', 'low', 0, 0, 'native', 1, 41, 'read', 41)
ON CONFLICT(tool_id) DO UPDATE SET
  risk_level=excluded.risk_level,
  requires_approval=excluded.requires_approval,
  requires_confirmation=excluded.requires_confirmation,
  dispatch_target=excluded.dispatch_target,
  connector_visible=excluded.connector_visible,
  connector_priority=excluded.connector_priority,
  connector_access_class=excluded.connector_access_class,
  sort_priority=excluded.sort_priority,
  updated_at=unixepoch();
