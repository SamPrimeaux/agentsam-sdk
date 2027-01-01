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

Money is always an integer in the currency's smallest unit.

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
- Subscription checkout and plan entitlements.
- Spending credits from AgentSam chat; only the Stripe app debits them today.
