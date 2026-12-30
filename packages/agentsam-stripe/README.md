# agentsam-stripe

One canonical Stripe plugin for AgentSam. Desktop/web/CLI are methods of
using AgentSam; this plugin is the payments door inside the app. Download,
install and account are free; upgrade inside the application.

- OAuth direction: outbound client to Stripe (Stripe MCP, https://mcp.stripe.com).
- Single authorization approves all tools within granted scopes; account-scoped.
- Grants: existing `agentsam_plugin_oauth_grants`; no new table, no invented secret.
- Health: connected only with active grant + scopes + fresh probe.
- AI usage: provider cost + 10% markup, meter event `agentsam_ai_usage_cents`,
  $0.01/unit. Meter creation blocked via MCP connector (no reviewed
  Billing Meter create operation, verified 2026-12-29) — Dashboard/API step.
- PayPal/Venmo/Google Pay: sibling adapters behind same capability contract.
