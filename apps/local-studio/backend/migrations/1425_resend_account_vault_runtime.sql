-- agentsam-engine: d1
-- Resend runs inside Local Studio. Its API key is selected from the authenticated
-- account's user_secrets row; no cross-Worker platform mail relay is required.
-- Preserve the existing execution policy and all per-account enablement choices.
UPDATE agentsam_plugins
   SET description = 'Account-owned Resend email provider. Credentials are stored in the account Vault and sends use the selected verified sender.',
       config_json = json_set(COALESCE(config_json, '{}'),
         '$.credential_source', 'account_vault',
         '$.secret_kind', 'provider_key',
         '$.sender_address_required', json('true'),
         '$.approval_required_for_send', json('true')),
       metadata_json = json_remove(json_set(COALESCE(metadata_json, '{}'),
         '$.source', 'local_studio',
         '$.readiness', 'account_vault_native',
         '$.connection_setup', 'settings_api_keys',
         '$.sender_address_required', json('true'),
         '$.inbound_webhooks', 'not_wired_in_local_studio'),
         '$.platform_api', '$.integration_authority'),
       updated_at = unixepoch()
 WHERE plugin_key = 'resend' AND provider_key = 'resend';
