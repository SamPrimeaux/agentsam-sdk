# agentsam-payments

Provider-neutral payments. The Stripe App (`apps/agentsam-payments-console`) and
server code share this one contract and Stripe adapter.

```sh
npm install && npm test
```

| Export | What it does |
| --- | --- |
| `PaymentProvider` | Payments, refunds, customers, disputes, payouts, balance |
| `createStripeProvider(stripe)` | Adapter over any official `stripe` client; holds no key |
| `createFixtureProvider()` | Invented sample data behind the same interface |
| `handleStripeWebhook(request, { secret, db })` | Verified, idempotent credit events |
| `createCreditLedger(db)` | Append-only prepaid credits: grant, reverse, spend, settle |
| `verifyStripeSignature(raw, header, secret)` | Signature check for webhooks and Stripe App requests |
| `rateTokenUsage`, `aggregateUsageAtoms` | Exact rate calculation and remainder preservation |
| `normalizeFinalTokenUsage`, `prepareMetronomeBatch` | Provider-final token normalization and dry-run Metronome payload validation |

Payment amounts are integer minor units. Usage rating uses finer exact integer atoms and explicit remainders; conversion to minor units only happens at aggregate settlement.

## Hosted setup (AgentSam Worker)

Routes live in `apps/local-studio/backend/worker/`: `payments-routes.js`
(billing, credits, webhook) and `stripe-app-routes.js` (Stripe app backend).
Schema: migration `1509_payments_credits_stripe_plugin.sql`.

Worker secrets, each entered at Wrangler's hidden prompt:

| Secret | Enables |
| --- | --- |
| `STRIPE_SECRET_KEY` | Billing reads, portal, credit checkout |
| `STRIPE_WEBHOOK_SECRET` | Credit grants; checkout stays off without it |
| `STRIPE_APP_SIGNING_SECRET` | Stripe app requests and link codes |

Point a Stripe webhook endpoint at `/api/webhooks/stripe` and subscribe the
events in `STRIPE_WEBHOOK_EVENTS`. Prices are found by the lookup keys in
`CREDIT_PACKS`, and checkout is refused if an amount differs.

## Not built

- PayPal or another second provider.
- File uploads as dispute evidence (text fields only).
- Production subscription checkout and runtime plan entitlements (sandbox checkout and lifecycle projection are implemented in Local Studio).
- Durable Metronome dispatch and invoice reconciliation (dry-run adapter only).
- Fractional prepaid credit settlement (existing ledger is whole cents).
- Spending credits from AgentSam chat; only the Stripe app debits them today.

## Agentic commerce (buyer-side Link)

The server-only export `@inneranimalmedia/agentsam-payments/commerce`
contains the Link Agent Wallet adapter, OAuth code/PKCE flow, scoped financial
reads, provider-neutral purchase proposal and receipt contracts, and a bounded
MPP payment executor. The merchant Stripe adapter remains separate: a merchant
Stripe API key cannot authorize a customer's wallet.

Local Studio routes:

| Route (prefix `/api/payments/agentic/`) | Method | Purpose |
| --- | --- | --- |
| `connect` | POST | Start explicit Link consent; return authorization URL |
| `callback` | GET | Verify account + actor + one-time state, exchange code, save grant |
| `connections` | GET | List only the signed-in actor's connection IDs and scopes |
| `disconnect` | POST | Revoke at Link, then remove local credential |
| `spend` | POST | Propose exact minor-unit amount, merchant, context, idempotency key |
| `spend-status`, `spend-cancel` | POST | Read redacted status, or cancel a request |
| `sources`, `balances`, `transactions` | POST | Scoped and bounded financial reads |

Use the authenticated **`/api/connections/stripe-link/start`** page for
permission selection and disconnect. No token or payment credential is exposed.
Every mutation is same-origin. Wallet grants are actor-bound even inside shared
accounts, and use the existing plugin OAuth state, encrypted grant, and
cross-isolate refresh lease. No new table or token store is needed.

Registered agent handlers `stripe-link.propose_spend`,
`stripe-link.spend_status` and `stripe-link.cancel_spend` use the same host
service and existing connected-tool approval queue. The mutations must be
registered as critical or confirmation-required. API keys cannot impersonate
the consenting customer. The Link approval is a separate, provider-owned
decision, and a purchase proposal does not complete a purchase.

### Configure before activation

1. In [Link settings](https://dashboard.stripe.com/link/settings), register a
   confidential OAuth application in live mode for the chosen Stripe account;
   supply the AgentSam brand assets and submit for approval. Suggested name:
   AgentSam, description: "Customer-controlled payments and commerce for agents".
   For the hosted product the precise callback is
   `https://agentsam.inneranimalmedia.com/api/payments/agentic/callback`.
   Only register actual HTTPS deployment origins, not arbitrary callback URLs.
2. Start with `userinfo:read` and `payment_methods.agentic`. Financial
   Connections data-recipient registration is required for external account
   scopes; obtain informed customer consent and complete the application data
   handling review before enabling them. Financial insights are US-only and
   have no sandbox, so verification must use expressly authorized data.
3. Provision the existing canonical plugin catalog from
   `LINK_AGENT_WALLET_REGISTRATION` (package export). It is deliberately not
   automatically installed or seeded into production; the host fails closed
   when the definition or permission catalog is missing. Register that
   definition in the existing registry, not a parallel permissions table.
4. Provision these **server-only** configuration values through the
   deployment's approved secret manager; no secret values in source or prompts:
   - `STRIPE_LINK_CLIENT_ID`
   - `STRIPE_LINK_PUBLISHABLE_KEY`
   - `STRIPE_LINK_CLIENT_SECRET`
   - `STRIPE_LINK_REDIRECT_URI` (the exact registered callback)
   Existing Vault key config is required for storing customer grants.
5. Keep `STRIPE_LINK_LIVE_SPEND` unset while validating test spend requests.
   Live spending requires a separate explicit activation:
   `STRIPE_LINK_LIVE_SPEND=enabled`. Do not use a merchant secret key for Link.

### Machine-payment execution boundary

`prepareMachinePayment` probes only a host-approved exact HTTPS endpoint
and creates a one-time SPT spend request for the single Stripe charge challenge,
within an installation-configured per-purchase limit. Persist the returned
intent as protected immutable run state, bound to the same consenting actor,
account, grant and run; never accept a reconstructed intent from the model.
`completeMachinePayment` requires provider approval, checks amount/currency
and environment, and uses the official Link SDK to compare the original
challenge and submit the SPT directly to the same seller. It does not forward
Link bearer tokens, merchant redirects or raw responses into model context.
An HTTP success is not proof of settlement: reconcile the spend status and
the seller's authoritative payment/order receipt. On ambiguous outcomes, query
on the original spend ID; do not create a second purchase automatically.

### Evidence and remaining release gates

- Package and Worker-route tests use the actual Link SDK and canonical Vault
  implementation with a deterministic simulated Link transport, not live
  customer wallets or actual money.
- The buyer-side MPP executor is a server-only integration primitive, not
  exposed to model tools or an arbitrary URL API. Integrating it with
  persisted authenticated run state and seller fulfillment is required before
  turning it on. Generic online/browser card execution is not yet wired.
- Financial read routes exist but raw financial records are not exposed through
  agent tools until the data-retention, consent and model-context policy is
  verified. Registration and a live-authorized read are still required.
- Seller-side UCP/ACP catalog, machine-payment acceptance (MPP/x402),
  embedded checkout/private-preview and additional payment providers are
  separate work. Do not represent those protocols as enabled merely because
  Link is integrated. Merchant purchase fulfillment remains webhook-driven.
- Verify the full hosted Worker bundle, actual registered OAuth callback,
  production permission catalog and connected-tool approval journey in the
  target environment. This implementation does not claim those gates passed.

References: [Link Agent Wallet](https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet),
[Link OAuth](https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet/oauth),
[Financial insights](https://docs.stripe.com/financial-connections/agents/financial-insights),
[Link SDK](https://docs.link.com/sdks/typescript),
[Machine payments](https://docs.stripe.com/payments/machine).
