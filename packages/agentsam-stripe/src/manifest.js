// Canonical AgentSam Stripe plugin. Marketplace/catalog/embed doors generate
// from this definition; they are not separate systems. No Stripe endorsement implied.
export const STRIPE_PLUGIN_MANIFEST = Object.freeze({
  plugin_key: 'stripe',
  display_name: 'Stripe',
  // Outbound OAuth client: AgentSam connects TO Stripe. Stripe is the
  // authorization server; AgentSam never issues Stripe credentials.
  oauth: Object.freeze({
    direction: 'outbound_client',
    authorization_server: 'stripe',
    mcp_endpoint: 'https://mcp.stripe.com',
    // Single authorization approves all tools within granted scopes.
    single_authorization: true,
    // Grants live in existing spine: agentsam_plugin_oauth_grants (1438),
    // states in agentsam_plugin_oauth_states (1348). No new table.
    grant_store: 'agentsam_plugin_oauth_grants',
    scope: 'account',
  }),
  // Merchant-facing capability contract; Stripe is today's adapter.
  // PayPal/Venmo/Google Pay arrive as sibling adapters, not rewires.
  capabilities: Object.freeze([
    'payments.charges', 'payments.subscriptions', 'payments.invoices',
    'payments.refunds', 'payments.disputes', 'payments.payouts',
    'payments.customers', 'payments.products', 'payments.coupons',
    'payments.usage_metering',
  ]),
  billing: Object.freeze({
    ai_usage_meter_event: 'agentsam_ai_usage_cents',
    ai_usage_unit_cents: 1,
    markup_percent: 10,
    // Blocked 2026-12-29: Stripe MCP connector reviewed write ops contain
    // no Billing Meter create operation; meter must be created via
    // Dashboard/API before metered price can attach to AI Usage product.
    meter_status: 'blocked_no_meter_create_operation',
  }),
});
