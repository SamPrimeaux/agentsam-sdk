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
| `createCreditLedger(db)` | Append-only prepaid credits: grant, reverse, spend |

Money is always an integer in the currency's smallest unit.

## Not built yet

- The webhook handler is not mounted on any Worker route.
- `migrations/0001_payments.sql` has not been applied to any live database.
- Checkout session creation, OAuth connect and a PayPal adapter.
- A won dispute does not restore reversed credits.
