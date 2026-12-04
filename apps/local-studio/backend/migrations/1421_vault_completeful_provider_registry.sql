-- agentsam-engine: d1
-- Completeful is a first-class provider backed by the account-owned Vault.
-- Preserve existing user_secrets rows and refresh stale provider metadata.
INSERT INTO agentsam_service_registry
  (service_name, label, kind, metadata_json, updated_at)
VALUES
  ('completeful', 'Completeful', 'commerce_provider',
   '{"provider_id":"completeful","credential_kind":"provider_api_key","credential_source":"account_vault","capabilities":["commerce.catalog.read","commerce.catalog.search","commerce.catalog.sync","commerce.design.create","commerce.product.sync","commerce.product.publish","commerce.order.quote","commerce.order.create","commerce.webhooks.read","commerce.webhooks.manage"]}',
   unixepoch())
ON CONFLICT(service_name) DO UPDATE SET
  label = excluded.label,
  kind = excluded.kind,
  metadata_json = excluded.metadata_json,
  updated_at = unixepoch();

UPDATE agentsam_plugins
   SET config_json = json_set(COALESCE(config_json, '{}'), '$.credential_source', 'account_vault', '$.credential_provider', 'completeful'),
       updated_at = unixepoch()
 WHERE plugin_key = 'completeful';
