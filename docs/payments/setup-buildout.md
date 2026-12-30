# Setup and buildout (our side)

Order matters: Stripe side first, Sam approves in Stripe, then repo/code.
No schema, table, migration, Worker, binding, secret, or version is created
without agreement. Existing spine tables first; a new table only when an
existing one provably cannot own the fact.

## Already done in Stripe (Live, 2026-12-24)

- Products/prices: Basic $29/mo, Grow $50, Advanced $150, Global $299,
  Plus $1,000; iAutodidact Learning $19/mo; ebook $29 one-time; AgentSam
  desktop-install $99 one-time; AI Usage product (no metered price yet).
- Intro coupons per tier: amount off = price − $1, repeating 3 months, so
  checkout = 3-day free trial, then $1/mo × 3, then full tier price.
- No checkout session, subscription, or charge has been created.

## Blocker: AI usage meter

Stripe (API 2025-03-31.basil+) requires a Billing Meter behind a metered
price. The Stripe MCP connector's reviewed write operations include prices
and billing portal, but no meter-create operation, so this cannot be done
through the plugin connection. Two routes:

1. Dashboard: Billing → Meters → create meter, event name
   `agentsam_ai_usage_cents`, aggregation sum, customer mapping by Stripe
   customer ID. Then attach $0.01/unit metered price to the AI Usage
   product with `markup_percent=10` metadata.
2. API key route with a restricted key scoped to meters/prices only.

Until the meter exists, AI usage billing is **Not built** regardless of how
good token capture is. See ai-usage-billing.md for the Metronome alternative.

## Tables (existing first)

- `agentsam_plugin_oauth_grants` / `agentsam_plugin_oauth_states` — plugin
  OAuth grants and in-flight states (Stripe MCP plugin, and any OAuth app
  flow). Account-scoped, single authorization per plugin.
- Run/usage ledger (`agentsam_agent_run` and pricing/spend authority landed
  in #1538/#1539) — per-run provider, model, tokens, cost. This is the
  source the meter reports from; never bill from a second ledger.
- Proposed only with agreement, if existing tables cannot own it: billing
  customer/subscription mirror (account → Stripe customer ID, subscription
  ID, tier, status, trial/intro end), connected-account mirror for Connect
  (account → connected account ID, charge type, onboarding state), webhook
  event log (event ID primary key for idempotency). Webhook is truth;
  D1 mirrors it, never the reverse.

## Endpoints we will need (Not built)

- `POST /api/billing/checkout` — create Checkout session for a tier:
  3-day trial, intro coupon, success/cancel back into the app.
- `POST /api/billing/portal` — customer portal session (manage/cancel).
- `POST /api/webhooks/stripe` — signature-verified, idempotent by event
  ID; handles checkout completed, subscription created/updated/deleted,
  invoice paid/failed, trial ending.
- `GET /api/plugins/stripe/status`, `POST /api/plugins/stripe/connect`,
  `/callback`, `/disconnect` — Stripe MCP plugin OAuth lifecycle.
- Connect (later, separate agreement): onboarding link creation, return/
  refresh URLs, `account.updated` and deauthorization webhooks.
- Stripe App (later): OAuth callback receiving the authorization code,
  code→token exchange with our secret key, refresh-token rotation.

## Secrets custody

- Stripe secret key and webhook signing secret: server-side vault / Worker
  secrets only. Never in localStorage, never in the repo, never in docs,
  never invented as shared glue between our own Workers (service bindings
  for that).
- Restricted keys preferred, scoped to the exact resources each job needs
  (e.g. Connect OAuth token exchange needs Write on Connect OAuth).
- Plugin OAuth tokens encrypted at rest in the grant store, same envelope
  pattern as other plugins; refresh before expiry so users are not
  re-prompted.
- Test-mode and live-mode keys/client IDs are different objects; a code
  from one mode cannot be exchanged with a key from the other. Sandbox
  first for every new flow.

## Build sequence (each step gated on the previous proof)

1. Meter created (Dashboard/API) → metered price attached. Proof: price
   visible on AI Usage product.
2. Checkout + portal + webhook slice in sandbox. Proof: test subscription
   with trial + intro coupon, webhook mirrors status, portal cancel works.
3. AI usage reporting from run ledger to meter (sandbox). Proof: known
   token run produces exact expected cents; duplicate report does not
   double-bill.
4. In-app upgrade surface (upsell inside the app only). Proof: free account
   enters app with no paywall, upgrades without leaving the product story.
5. Stripe MCP plugin merged and probed live. Proof: connect → tools list →
   read call → disconnect revokes.
6. Connect decision (separate account question, charge type, liability)
   before any Connect code.
7. Stripe App + Marketplace only after 1–5 are stable; review checklist in
   team-review-checklist.md.
