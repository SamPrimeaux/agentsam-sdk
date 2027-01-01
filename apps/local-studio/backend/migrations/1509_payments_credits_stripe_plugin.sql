-- agentsam-engine: d1
-- Prepaid AI credits (account-owned ledger) and Stripe account connect through
-- the existing plugin OAuth broker. Additive: nothing existing is altered.

CREATE TABLE IF NOT EXISTS agentsam_credit_ledger (
  id           INTEGER PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES accounts(id),
  kind         TEXT NOT NULL CHECK (kind IN ('purchase', 'reversal', 'usage')),
  ref          TEXT NOT NULL,
  payment_id   TEXT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (kind, ref)
);

CREATE INDEX IF NOT EXISTS agentsam_credit_ledger_account ON agentsam_credit_ledger (account_id);
CREATE INDEX IF NOT EXISTS agentsam_credit_ledger_payment ON agentsam_credit_ledger (payment_id);

INSERT INTO agentsam_plugins (
  plugin_key, family_key, provider_key, plugin_kind, category, display_name, short_name, description,
  mention_aliases_json, endpoint_url, transport, auth_type, oauth_connect_url, config_json, metadata_json,
  sort_priority, health_strategy
) VALUES (
  'stripe', 'commerce', 'stripe', 'mcp', 'business', 'Stripe', 'Stripe',
  'Connect your Stripe account so AgentSam can look up payments, customers, invoices and disputes. Anything that changes your account asks for approval first.',
  '["stripe","@stripe"]', 'https://mcp.stripe.com', 'remote_jsonrpc', 'oauth', 'https://mcp.stripe.com',
  '{"oauth_resource":"https://mcp.stripe.com","resource_metadata_url":"https://mcp.stripe.com/.well-known/oauth-protected-resource","authorization_server_metadata_url":"https://access.stripe.com/.well-known/oauth-authorization-server/mcp","oauth_issuer":"https://access.stripe.com/mcp","oauth_scopes":["mcp"]}',
  '{"standard_mcp":true,"identity_mode":"oauth_state_bound","docs_url":"https://docs.stripe.com/mcp","connect_label":"Connect Stripe","store":{"listed":1,"tagline":"Payments, customers and disputes"}}',
  40, 'oauth_probe'
) ON CONFLICT(plugin_key) DO NOTHING;
