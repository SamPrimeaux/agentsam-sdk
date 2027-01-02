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
| `handleStripeWebhook(request, { secret, db, namespace })` | Verified, idempotent credit events |
| `createCreditLedger(db)` | Durable purchase intents, grants, refund/dispute facts, reservations and exact settlements |
| `createFinancialJournal(db)` | Balanced, immutable, atomic minor-unit journal |
| `verifyStripeSignature(raw, header, secret)` | Signature check for webhooks and Stripe App requests |

Money is always an integer in the currency's smallest unit.

## Hosted setup (AgentSam Worker)

Routes live in `apps/local-studio/backend/worker/`: `payments-routes.js`
(billing, credits, webhook) and `stripe-app-routes.js` (Stripe app backend).
Schema: migrations `1509_payments_credits_stripe_plugin.sql` and
`1511_financial_kernel.sql` in the hosted migration directory.

Worker secrets, each entered at Wrangler's hidden prompt:

| Secret | Enables |
| --- | --- |
| `STRIPE_PLATFORM_ACCOUNT_ID` | Stable Stripe processor account namespace; checked against /account before checkout |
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

## Link Agent Wallet (customer purchases)

Distinct from Stripe Billing, Stripe Connect, and the merchant Stripe MCP app.
The hosted Worker uses a registered confidential OAuth client and stores
account-specific grants in the existing encrypted plugin OAuth grant store.
Register a single HTTPS URI with the path `/api/oauth/stripe-link/callback`
on the hosted application origin. Request only `userinfo:read` and
`payment_methods.agentic`.

After Stripe approves the OAuth app, set the server-side configuration
`LINK_OAUTH_CLIENT_ID`, `LINK_OAUTH_CLIENT_SECRET`,
`LINK_OAUTH_PUBLISHABLE_KEY`, and optionally `LINK_OAUTH_REDIRECT_URI`
(the exact registered URL; defaults to the current HTTPS host plus the callback
path). Never put client secrets or tokens in a prompt, browser, logs or Git.
Apply the additive Link plugin migration and deploy from clean main.

Endpoints: POST `/api/oauth/stripe-link/start`, GET
`/api/oauth/stripe-link/callback`, GET `/api/oauth/stripe-link/status`,
POST `/api/oauth/stripe-link/disconnect`. The callback requires the same
signed-in account, consumes state once, performs PKCE code exchange and
stores only encrypted grant material. Refresh is serialized using the
existing grant lease; disconnect revokes upstream before removing local
credentials. UI: account billing settings.

The OAuth grant does not authorize a particular purchase. Spend requests,
purchase confirmation, payment credential retrieval, and checkout execution
must have their own policy-enforced tools; they are not exposed by this
OAuth implementation. Live verification requires approved credentials and a
real user consent flow.


## Financial kernel (Wave 1)

The journal records currency-specific integer minor units. The credit ledger records
integer service-entitlement units, not money or an external wallet. For the existing
USD product, one internal unit covers one cent of metered service cost; the existing
UI displays four internal units as one credit. The pack's units and price are frozen
independently on the purchase intent. Changing this conversion requires an explicit
product migration, not a processor adapter change.

Provider identity is (provider, merchant account reference, live/test). Apple Pay
and Google Pay may be payment methods under a processor, while PayPal can have its
own provider adapter. None of these names appear as columns in the kernel. Stripe
Link OAuth authorizes payment methods separately; it does not confer credit balance
or autonomous purchase permission.

Journal entries are written atomically using D1 batch; postings must balance within
one ownership, currency and environment scope. Posted entries and facts cannot be
edited; corrections use new entries. Provider-to-journal recognition and financial
reconciliation are subsequent work, not implied by a credit grant.

Reservations with unknown provider usage remain reserved beyond their review time.
Review and settle with independently verified metering evidence; do not simply
expire them. Refunds or disputes after spending can produce negative availability,
which blocks additional spends. Contradictory terminal dispute facts block new
spends pending manual reconciliation; overlapping refund/loss evidence conservatively
reduces entitlement until reconciled.

### Coordinated cutover (not automatically executed)

1. Keep a D1 Time Travel bookmark and complete local export; verify the export hash
   and restore on a separate SQLite copy. The SQLite dump is for offline recovery/audit;
   the D1 bookmark is the native remote restoration mechanism.
2. Disable legacy checkout creation and drain in-flight checkout sessions, pending
   payments, asynchronous payment deliveries and spend requests. Reconcile unpaid,
   paid-but-ungranted, and completed legacy purchases against provider statements.
   The migration deliberately aborts if the old credit ledger contains any rows.
   Do not bypass the guard or delete data to make it pass.
3. Configure the actual Stripe platform account id and correct mode key/webhook
   secret. Test and live must never share an entitlement balance. Confirm provider
   account ownership through /account. Verify no old Worker or client can still
   initiate checkout using legacy metadata. Old tagged paid events fail closed for
   review instead of being silently acknowledged.
4. Apply the exact canonical migration and updated Worker together during the approved
   maintenance window. Existing clients must send a checkout request_id. Do not deploy
   an old Worker against the new schema. The retained legacy table is write-blocked.
5. Run sandbox end-to-end checkout, webhook replay, refund, dispute, and usage
   reconciliation smoke tests before production enablement. Review negative balances,
   unresolved reservations and conflicting facts. Never use real charges to test.
6. Rollback requires a coordinated recovery plan; after new transactions are accepted
   a blind database restore would lose them. Preserve and reconcile all later events.

This wave does not replace invoices, subscriptions, balances held by payment processors,
provider settlement accounting, tax, payout, wallet authorization, or usage pricing.

## Payment transactions and reconciliation (Wave 2)

Host-owned migration `1512_payment_reconciliation.sql` is the authoritative source. Apply after Wave 1. Existing Wave 1 credit grants
and maximum refund totals are backfilled without fabricating processor settlements.

- `financial_payment_transactions`: immutable captured amounts and incremental
  cumulative refund deltas, linked to the canonical credit grant.
- `financial_provider_movements`: scoped, immutable processor statement evidence
  (gross, fee, net, currency); no payment-method-specific schema.
- `financial_settlement_recognitions`: once-only matching of capture/refund evidence
  to the corresponding grant. The match and journal postings are atomic.
- `financial_payment_reconciliation` and `financial_unmatched_provider_movements`:
  reconciliation position and unresolved evidence; no silent currency conversion.
- `financial_reconciliation_queue`: leased, revision-aware retry work, not financial
  truth. The existing Worker cron drains at most two payments per invocation.
- `financial_provider_payout_facts` and `financial_provider_payout_positions`:
  merchant-scoped status evidence. Processor paid is not independent bank receipt
  confirmation. No allocation of a merchant payout to a particular customer.

Captures debit processor clearing and credit purchase liability. Refunds reverse
the corresponding amounts. Linked processor movements clear the receivable against
processor balance and actual fees. Credit purchase liability is not recognized
revenue; allocating earned revenue from service consumption, loss/write-off
classification, FX accounting and bank-statement reconciliation require separate
verified accounting rules. Dispute cash movements and unmatched/FX/overlapping
movements stay in the review view until their accounting disposition is authorized.
Do not report them as reconciled cash. A payout reported paid is not bank evidence.
No accounting treatment here represents a legal/tax determination.

`createPaymentReconciliation`, `ProcessorReconciliationAdapter`,
`reconcileProviderPayment`, and `recordProcessorPayoutFact` are the trusted
server-side contracts. Provider adapters return normalized evidence, not raw card
or customer details. The Stripe reader checks merchant identity and mode, pages
refunds/disputes, imports actual balance transactions, and recovers missed refund
or dispute facts. It does not move money. The shared Worker cron calls it; other
processors can implement the same read contract without schema changes.

### Local configuration and acceptance gate

- The host's non-secret platform account binding is in wrangler.jsonc. This
  installation-specific value must equal /account under the actual Worker key;
  the SDK package has no embedded Stripe account ID.
- The remote Worker must have a usable scoped STRIPE_SECRET_KEY and matching
  STRIPE_WEBHOOK_SECRET. STRIPE_APP_SIGNING_SECRET is separately required for
  merchant-app requests. Use the approved configuration/deployment window for
  secret changes; do not commit secrets or copy a live key into test configuration.
- For local sandbox runs, override STRIPE_PLATFORM_ACCOUNT_ID with the actual
  sandbox account ID and inject test-mode credentials through the existing
  secret-loading mechanism. Test and live are not interchangeable.
- Subscribe the exact webhook events exported by STRIPE_WEBHOOK_EVENTS,
  including payout observations. Never activate a webhook in production before
  both migrations and the updated handler are running.
- Before cutover, reconcile all outstanding legacy checkouts with authenticated
  provider records. Authenticate the sandbox, exercise a real test-mode checkout,
  confirm capture/refund and replay, then inspect journal and reconciliation
  views. An isolated fixture or local D1 proof is not a genuine processor proof.
