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

## Charging mechanism: Stripe subscriptions + a single usage billing authority

Stripe currently recommends Metronome for new usage billing. Keep the platform
subscription in Stripe Checkout/Billing and use the same Stripe Customer for
usage invoices if Metronome is adopted. Do not send the same usage to both
Metronome and Stripe's basic meters. Stripe remains the payment and tax
processor. AgentSam retains its existing runtime cost/pricing and spending
authority; managed rates are not a substitute for admission controls.

The current implementation prepares exact provider-final token events for a
Metronome sandbox without making any network or account writes. A rate-card
coverage check requires the exact model author/model, serving provider, context
tier, service tier, region and token bucket. Unknown or estimated cost, BYOK,
local execution, failed requests and previously charged prepaid usage cannot
enter this stream. Metered tools and compute need their own measured product
rates; never invent token equivalents. Choose one configured usage billing
backend per account and persist that selection on the finalized usage receipt.

The package exports fixed-point rating using BigInt (10^-19 USD atoms), with
remainder-preserving aggregation into the existing runtime's nano-USD units or
invoice cents. Rates are supplied as decimal strings from the versioned
pricing authority. Do not use a fractional value in a Stripe meter. If Basic
Billing is retained for simple usage, send integral normalized amounts with
the correct per-unit price and carry the remainder; do not divide quantities
while retaining the old unit price.

The current prepaid credit ledger still stores integer cents. Do not switch
runtime AI charging to this precise rating until that same ledger has an
approved, backward-compatible precision migration and atomic reservation and
settlement. Do not add a second balance ledger. The existing ACP run reservation
ledger is currently an upper-bound spend control, not trusted payment evidence;
its client-reported observations are not merchant-billable receipts.

Commercial decisions still needed before live billing: markup/allowances,
tax registrations and collection, payment recovery and explicit risk-review
resolution policy. The current baseline of 10% markup is not net profit.

## Subscription sandbox integration

The existing authenticated Settings plan picker consumes `GET /api/billing/plans`;
`POST /api/billing/subscriptions/checkout` accepts a plan ID and opaque quote.
The server reads actual Stripe Price, Product and optional Coupon objects,
requires fixed monthly licensed USD prices, verifies live/test mode, and
rechecks the exact quote. Stripe dynamically selects eligible payment methods.
A first-subscription trial or repeating fixed discount is displayed only when
eligible and verified. An existing subscription redirects to management, not a
second checkout. The D1 customer link is keyed by AgentSam account, Stripe
merchant identity and mode. A durable outstanding checkout attempt recovers
uncertain provider replies with the same idempotency key.

Enable only on an **isolated sandbox deployment and sandbox database**, never on
the shared production D1/Worker. Do not reuse a leaked secret. The migration
`1510_billing_checkout_authority.sql` is additive and needs review/application
to the sandbox database. Configuration is intentionally inert by default:
- `AGENTSAM_SUBSCRIPTION_CHECKOUT_MODE=test` (live is rejected by this lane).
- `AGENTSAM_SUBSCRIPTION_CATALOG`: JSON array of plan IDs with sandbox Price
  IDs, optional coupon IDs and optional trial_days. For example, a single
  entry has id "basic", price "price_EXAMPLE", optional coupon "coupon_example",
  and trial_days 3. Use real verified sandbox catalog objects, not these
  placeholders. Do not copy live IDs into the portable package.
- Existing server-only `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` must be
  the sandbox credential and event signing secret. Keep secrets in the
  installation's approved credential custody.

Register the existing webhook endpoint for the events exported by
`STRIPE_WEBHOOK_EVENTS` using the modern Stripe API version. Signed subscription
and invoice events reconcile the current Subscription and latest Invoice to the
customer link, with a projection of trial, paid, inactive, payment required or
risk review. Refunds, disputes and Radar warnings resolve invoice payment
associations, and set a sticky risk-review hold. A stale event cannot authorize
access via its own body. Existing prepaid-credit event handling is preserved.
The new projection is sandbox evidence only: it is not yet production feature
entitlement enforcement, and no live-mode checkout is enabled.

Complete sandbox acceptance with a real sandbox customer: verify purchase,
pending payment, trial conversion, renewal, failed payment and portal recovery,
cancellation, duplicate events, dispute/refund, account isolation, and tax
configuration. For Metronome, approve the sandbox workspace and managed rate
card, create the customer/contract and send only verified finalized receipts,
using durable batch delivery and reconciliation to a draft Stripe usage invoice.
This lane does not create those objects, consume prepaid AI credits in chat,
send ingestion events, or configure live products/credentials.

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
