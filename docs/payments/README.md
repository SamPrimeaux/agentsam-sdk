# Payments documentation

Curated 2026-12-29 from Stripe's own docs (Apps upload/install, OAuth 2.0 app
migration, full-page apps, Marketplace publishing, post-install actions,
Connect OAuth for Standard accounts, Accounts v2 SaaS configurations, LLM
token billing, prorations vs meters) and AgentSam's current state.

Plain-English rule for this folder: every claim is marked **Live**,
**Prepared (not merged/live)**, or **Not built**. If it is not marked Live,
do not tell a customer it works.

## Read in this order

1. [stripe-architecture.md](stripe-architecture.md) — MCP vs Stripe Apps vs
   Connect vs Billing: four different Stripe doors, which one is for what.
2. [setup-buildout.md](setup-buildout.md) — our build steps, tables,
   endpoints, secrets custody, and the AI-usage meter blocker.
3. [customer-onboarding.md](customer-onboarding.md) — what a user/customer
   actually does: free install, trial, intro pricing, connect their Stripe,
   manage or cancel.
4. [ai-usage-billing.md](ai-usage-billing.md) — token/cost capture, markup,
   meters vs Metronome, prorations only for subscriptions.
5. [team-review-checklist.md](team-review-checklist.md) — Marketplace review
   requirements before anyone submits anything.

## Current state at a glance (2026-12-29)

- **Live in Stripe:** AgentSam Basic $29/mo, Grow $50, Advanced $150,
  Global $299, Plus $1,000; iAutodidact Learning $19/mo; ebook $29
  one-time; AgentSam (desktop install method) $99 one-time; AI Usage
  product; intro coupons (price − $1, repeating 3 months). Prices/names are
  a baseline and may fluctuate.
- **Blocked:** AI Usage metered price — Stripe requires a Billing Meter
  first, and meter creation is not available through the Stripe MCP
  connector. Dashboard or API-key route required.
- **Built, not deployed:** `packages/agentsam-payments` (Stripe and sample
  providers, webhook handler, credit ledger) and the Dashboard app in
  `apps/agentsam-payments-console`. They replace `packages/agentsam-stripe`.
- **Not built:** checkout wiring, webhook route and migration, subscription state in
  AgentSam, Connect onboarding for customers, Marketplace
  listing.
- Download, install, and account creation are free. Upsell happens inside
  the application, never before a user can enter. Desktop is a method of
  using AgentSam, not a separate product.
