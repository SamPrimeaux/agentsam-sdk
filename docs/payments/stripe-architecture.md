# Stripe architecture: four doors, do not confuse them

Stripe has several unrelated ways to integrate. Most confusion comes from
treating them as one thing. They are not.

## 1. Stripe Billing (charging our own customers) — primary door

What it is: our Stripe account sells AgentSam subscriptions and AI usage.
Checkout collects the card, Billing runs the subscription, webhooks tell
our backend what changed.

Use for: Basic/Grow/Advanced/Global/Plus, iAutodidact, ebook, trial
(3 days free), intro ($1/mo × 3 via coupon), AI usage meter, customer
portal for manage/cancel.

State: products/prices/coupons **Live**; checkout/webhooks/portal wiring
**Not built**.

Google Pay / Apple Pay / PayPal / Venmo note: these are payment methods
inside Checkout/Elements (Express Checkout Element shows the buttons a
device supports), not separate integrations to build first. Enable methods
in Stripe settings; do not hand-roll four payment stacks.

## 2. Stripe MCP (agent tools over a user's Stripe account)

What it is: `https://mcp.stripe.com`. A user authorizes once (OAuth) and an
agent can call Stripe tools on that account. No app registration by us.

Use for: the `agentsam-stripe` plugin inside AgentSam, so a user (or their
agent) can inspect/manage their own Stripe from our app with clean OAuth.

State: plugin skeleton **Prepared** on PR #1545; not merged, not live.
Single authorization approves all plugin tools; account-scoped; health is
only "connected" when grant + scopes + fresh probe all pass.

Limit proven 2026-12-29: the MCP write catalog has no Billing Meter create
operation, so the AI-usage meter cannot be created through this door.

## 3. Stripe Connect (our customers sell through us)

What it is: customers connect their own Stripe accounts to our platform so
they can take payments for their products, and we act on their behalf
(create charges/products/subscriptions, take an application fee if agreed).

Use for: e-commerce/CMS merchants and SaaS customers who want AgentSam to
run their storefront payments. This is the "connect their Stripe to handle
their products/payments" door.

Key facts from Stripe docs:

- OAuth for Standard accounts is no longer recommended for new platforms;
  Stripe recommends Connect Onboarding for Standard accounts instead.
  Legacy OAuth flow: authorize link with platform `client_id`,
  `scope=read_write`, `state` for CSRF; redirect back with a one-time code
  (5-minute expiry); exchange code at the token endpoint with our secret
  key; store the returned account ID (`stripe_user_id`); act for them with
  the `Stripe-Account` header. Deauthorize via the OAuth deauthorize
  endpoint; watch `account.application.deauthorized` webhooks.
- Accounts v2 (recommended for new SaaS platforms): one Account object can
  carry both a Merchant configuration (they collect payments) and a
  Customer configuration (they pay us a subscription) — no separate
  Customer object to keep in sync. Limitations: OAuth-connected accounts,
  recipient service agreements, treasury/issuing and some preview payment
  methods still need Accounts v1.
- Charge type is a money-flow decision: direct charges (customer's account
  owns the charge) vs destination charges (platform creates it, funds flow
  to the customer, optional application fee). Decide per product before
  building; this decides liability, fees, and reporting.
- Platform controls (payout timing, co-branding, extension access) exist
  for full-Dashboard connected accounts. Full-access third-party extensions
  are blocked when the platform owns loss liability.

State: **Not built.** No Connect platform setup, no onboarding, no
connected accounts. Agreement required before schema/secrets.

## 4. Stripe Apps (UI inside the Stripe Dashboard + Marketplace)

What it is: an app that lives inside Stripe's Dashboard (drawer views,
settings page, or full-page view with tabs), uploaded with the Stripe CLI
(`stripe apps upload`), installed per account, optionally published to the
App Marketplace after review. OAuth 2.0 apps (`stripe_api_access_type:
oauth`, public distribution, allowed redirect URIs) are the secure
replacement for old plugins that asked users for raw API keys — banned
since 2024-09-30; secure options are restricted API key, OAuth 2.0, or
Connect.

Use for: distribution/discovery inside Stripe and a Dashboard-native
management surface. It is a door, not the payments engine — the canonical
plugin stays `agentsam-stripe`; the Marketplace app is a generated door of
it, never a second implementation.

Hard constraints from Stripe docs:

- One public app per Stripe account. A Connect-enabled account cannot
  publish an app — if we need both Connect platform and a public app, they
  need separate Stripe accounts. Decide this before creating anything.
- App name cannot contain "Stripe", "app", "free", "paid", "RAK",
  "Generator", "Authenticator", "API Key". Max 35 characters, must match
  manifest and listing.
- `allowed_redirect_uris` must never contain localhost or dummy URLs.
- Upgrade/checkout buttons must route to our own pricing page first, then
  to Stripe Checkout — never straight to Checkout.
- Full-page view: `stripe.dashboard.fullpage` viewport, tabs with routing,
  Overview first, ListPage/DataTable for lists, DetailPage for detail,
  FocusView for create/edit, onboarding view with task list, post-install
  action (open app / full-page / onboarding / settings / external link).
- Upload flow: `stripe login`, `stripe plugin install apps`,
  `stripe apps create`, grant permissions with explanations,
  `stripe apps upload`, install in sandbox, external test, then live.
  Signing secret becomes available after upload for backend connection.

State: **Not built.** No Stripe App, no manifest, no listing.

## Which door for which job

| Job | Door |
|---|---|
| Charge AgentSam subscriptions / AI usage | Billing (our account) |
| User manages their Stripe from AgentSam via agent tools | Stripe MCP plugin |
| Customer sells their products through AgentSam | Connect |
| Presence inside Stripe Dashboard / Marketplace discovery | Stripe Apps |
| PayPal/Venmo/Google Pay as sibling options | Payment methods in Checkout first; separate adapters only if a method is not reachable through Stripe |
