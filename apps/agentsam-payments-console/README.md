# AgentSam Payments (Stripe Dashboard app)

Full-page Stripe app: overview, payments, payment detail with refunds, customers,
disputes, payouts. Data access comes from `packages/agentsam-payments`.

## Run it

    npm run setup     # builds the payments package, installs the app
    stripe login
    npm start         # preview in the Stripe Dashboard, sample data

`npm run start:live` reads the signed-in Stripe account through the Dashboard
session. It needs no secret key. Use a sandbox first: a confirmed refund in live
mode moves real money.

`npm test` and `npm run typecheck` check it without a Stripe account.

## Data source

`constants.DATA_SOURCE` in the manifest is the only switch. `stripe-app.json`
says `sample`; `stripe-app.live.json` says `live`. Upload with the live manifest
when releasing to real users.

## Before publishing

- Preview every screen in the Dashboard. Tests render components but do not show layout.
- Replace the placeholder icon if wanted.
- Add the support, privacy and listing details Stripe's review asks for.
- Dispute evidence submission and payment search are not built.
- Payments filter applies to the rows already loaded.
