-- agentsam-engine: d1
-- Register Link Agent Wallet separately from merchant Stripe MCP and billing.
-- OAuth secrets and pending state use the existing account-owned Vault grants.
INSERT INTO agentsam_plugins (
  plugin_key, family_key, provider_key, plugin_kind, category, display_name, short_name,
  description, mention_aliases_json, endpoint_url, transport, auth_type, oauth_connect_url,
  config_json, metadata_json, composer_visible, settings_visible, sort_priority, health_strategy
) VALUES (
  'stripe-link', 'commerce', 'stripe_link', 'oauth', 'business', 'Link Agent Wallet', 'Link',
  'Connect your own Link wallet for authorized agent purchases.',
  '[]','https://api.link.com','http_rest','oauth',NULL,
  '{"execution":{"requires_install":true},"oauth_permissions":{"version":1,"default_scopes":["userinfo:read","payment_methods.agentic"],"available_scopes":["userinfo:read","payment_methods.agentic"],"required_scopes":["userinfo:read","payment_methods.agentic"]}}',
  '{"oauth_provider":"stripe_link","credential_owner":"account","configuration_surface":"billing","docs_url":"https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet"}',
  0,0,41,'oauth_probe'
) ON CONFLICT(plugin_key) DO NOTHING;
