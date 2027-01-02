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

Use for: the `agentsam-payments` package inside AgentSam, so a user (or their
agent) can inspect/manage their own Stripe from our app with clean OAuth.

State: OAuth connect is not built.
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
package stays `agentsam-payments`; the Marketplace app is a generated door of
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

### Managed platform billing signing-secret rotation

Operations → Webhooks now has a **Platform Stripe billing webhook** card only for
a platform superadmin with active owner/admin membership in the owning Account.
Use the platform's own account, not a merchant's account. Generic inbound Stripe
receivers are deliberately not an authority for credit issuance.

1. Create a restricted Stripe key in the same Stripe account/environment as
   billing, allowing account read and webhook endpoint read/write. Store it in
   the platform Account's existing Vault as a Stripe provider API key. Use
   the existing Vault replacement flow when that management key itself rotates.
   The separate checkout key must also allow reading its own Stripe account.
2. In Workbench find the existing platform billing webhook endpoint ID. Select
   the Vault key and enter that endpoint ID in Operations. The API checks
   the endpoint URL, current status, credit-event subscriptions, Stripe account and
   live/test environment before creating a replacement. The replacement subscribes
   to the complete current billing event catalog, including newer subscription
   and risk events; existing credit-only endpoints can still be upgraded.
3. Rotate. The server creates a replacement with a durable idempotency key,
   writes its signing secret directly to the encrypted Vault, and exposes only
   the provider endpoint ID and status. The existing endpoint stays enabled.
   Deliver a genuine subscribed Stripe event to the replacement: a verified
   non-Connect event, including a deduplicated already-processed event,
   advances the replacement to verified. Don't make a live charge just to
   test this feature.
4. Refresh, review the status, check Stripe Workbench for unresolved deliveries on the previous endpoint, and explicitly complete the rotation. The
   server requires the new signing secret's delivery proof and existing
   account step-up confirmation, disables (does not delete) the previous
   endpoint, promotes the Vault reference, and retires the old acceptance
   path. Existing event/credit ledger idempotency applies during overlap.
5. After successful promotion, the legacy Worker `STRIPE_WEBHOOK_SECRET`
   is ignored for this route; sandbox subscription checkout and signed
   subscription reconciliation also use the managed receiver. Remove the unused binding in a separate
   authorized deployment after verifying real delivery. Do not remove it
   prematurely, or manually disable the original endpoint before proof.

If the Stripe request or Vault write fails, resume the same rotation; the
creation idempotency key is stored in the webhook registry. If the recovery
window expires, inspect Workbench and reconcile manually rather than creating
a second replacement. If disabling succeeds but promotion fails, the pending
secret is still accepted; retry completion. The old endpoint is retained
disabled for recovery, not automatically deleted. This feature does not
automate Stripe API-key rotation or Connect merchant endpoint provisioning.

No new tables, credentials registry, or Worker bindings are required. The
reserved platform billing row uses `agentsam_webhooks`, account ownership,
`connection_ref` for the selected Vault credential, and `secret_ref` for the
current signing credential. Pending references and state are persisted in
registry metadata. No plaintext credential is written to the row or returned
by the Operations API.


## Customer-owned Stripe webhook management

The platform billing webhook is an isolated, privileged consumer of the shared
Stripe lifecycle. Each customer account can independently manage its own
Stripe events from Operations → Webhooks without exposing platform billing
or another customer's credentials.

1. An account owner or admin saves a restricted Stripe API key belonging to
   that customer's Stripe account in the existing Vault (Stripe account read
   and webhook endpoint write permissions). Use a test key for a sandbox.
2. Create an inbound Stripe receiver, then open **Manage with Stripe**.
   Select the account-owned Vault credential and specific Stripe event types.
   Provisioning creates the provider endpoint and saves its signing credential
   directly in the encrypted Vault. An existing verified manual Stripe receiver
   can instead adopt a matching enabled endpoint by ID.
3. Deliver a real subscribed test event to the endpoint and inspect Operations.
   The same receiver ID, account-scoped event ledger and hooks/workflows are
   used for both manual and managed Stripe receivers. Payload storage keeps
   only normalized event fields, and failed processing returns a retryable
   HTTP response. Event IDs deduplicate within the receiver.
4. Rotate signing credentials using the same replacement/proof/cutover
   procedure as platform billing. Only authenticated subscribed deliveries
   accepted by the replacement credential after successful processing allow
   completion. The old provider endpoint is disabled rather than deleted.
   Provider event selection, pause, resume, and retirement are managed from
   the same surface. Mutating actions require the existing account passkey
   step-up and persist an operation before changing the provider.

The SDK's provider-only Stripe endpoint lifecycle uses the official Stripe
client; the host owns authorization, account-scoped Vault resolution,
durable registry state, and event dispatch. The management key is explicitly
selected from the account's Vault, never inferred from the platform key.
The Stripe account ID and test/live mode are checked before every provider
mutation. No new registry, tables, bindings, or tenant identifiers are needed.

This slice does not register a Stripe OAuth client, onboard Connect merchants,
or manage Connect-scoped webhook deliveries. Direct customer Stripe accounts
use their own restricted keys; Connect onboarding and its distinct event
routing are a separate integration. Never share or paste raw credentials into
chat or logs.
