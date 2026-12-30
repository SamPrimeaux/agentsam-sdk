# AI usage billing: fair, accurate, never costing Sam on the back side

## The rule

Subscription buys the platform. AI usage is metered separately at actual
provider cost plus a reasonable, very minimal percentage markup (baseline
10%). A user who burns more AI pays for the AI they burned; a light user
never subsidizes a heavy one; Sam never eats provider cost.

## Capture (source of truth)

Every model call records, on the existing run ledger: account, provider,
model, input/output/cached/reasoning tokens, provider rate version, and
computed provider cost. Pricing authority/spend limits in D1 landed in
#1538/#1539; the meter reports from that ledger and nowhere else.

Accuracy rules:

- Price table per model is versioned and effective-dated; a provider price
  change never retro-bills past runs.
- Failed calls are not charged.
- Usage events are idempotent (one event per run ID); retries never
  double-bill.
- Pre-flight estimate + spend cap admission before the call; settle actual
  after. Hard stop at cap unless the user raised it. No silent overage.
- Usage page shows every run: model, tokens, provider cost, markup,
  charged amount. Same numbers support sees.
- BYOK users: their key, their provider bill, zero AI markup from us.

## Charging mechanism: meters vs Metronome

Option A — Stripe Billing Meters (current plan): send usage events
(`agentsam_ai_usage_cents`, value = provider cost cents × 1.10) against
the customer's metered price; Stripe aggregates and invoices at period
end alongside the subscription. Blocker: meter creation is not available
through the Stripe MCP connector; create it in Dashboard or via API key,
then attach the $0.01/unit price. Simple, one vendor, enough for
cost-plus-markup.

Option B — Metronome (Stripe's usage-billing partner, LLM token billing in
public preview): Stripe syncs OpenAI/Anthropic/Google model prices, we set
margin, send token events (customer, model, token type, count), Metronome
rates in real time and invoices through Stripe. Supports credit packs/
top-ups, included-usage tiers, hybrid flat + overage. Worth it if/when
credit packs or complex rate cards become real; it is another vendor and
another ledger to reconcile, so not before Option A proves demand.

Decision needed from Sam before building either beyond the meter: markup
percent final number, included-usage allowance per tier (if any), credit
packs yes/no. Baseline in Stripe metadata today: 10%.

## Prorations: subscription only, never usage

Prorations adjust prepaid subscription charges when a plan changes
mid-cycle (upgrade halfway = debit the difference for the remainder;
downgrade/cancel item = credit unused time). Controlled by
`proration_behavior`: `create_prorations`, `none`, `always_invoice`.

Metered AI usage is not prorated: it is billed on actual consumption at
period end. Mixing the two is how customers get bills nobody can explain.
Plan changes prorate; tokens meter. That sentence is the whole policy.

## Guardrails

- Per-account and per-key spend caps, alerts at 50/80/100%.
- Rate limits per tier; abuse stops at admission, not after the invoice.
- Trial/intro accounts still meter usage (trial is platform-free, not
  unlimited free AI) unless Sam explicitly grants an allowance.
- Reconcile monthly: provider invoices vs ledger cost vs metered charges;
  any gap is a bug with an owner, not a rounding shrug.
