# Team review checklist: Stripe App Marketplace (and general payments readiness)

For whoever picks this up later. Nothing here is submitted yet; the Stripe
App is Not built. Review takes about 4 business days per round, and any
change to app or listing means resubmit and re-review.

## Before building the app

- [ ] Account question settled: one public app per Stripe account, and a
      Connect-enabled account cannot publish an app. If we run Connect
      and a public app, they live on separate Stripe accounts.
- [ ] App name legal: ≤35 chars, no "Stripe", "app", "free", "paid",
      "RAK", "Generator", "Authenticator", "API Key"; identical in
      manifest and listing. Public listing name baseline: AgentSam.
- [ ] Icon: square PNG/JPG ≥300×300, <10MB, identical in manifest and
      listing, no other company's logo, no implied endorsement.
- [ ] Auth method chosen once (OAuth 2.0 public app): after upload the
      API authentication method cannot be changed.
- [ ] `allowed_redirect_uris`: production HTTPS only, no localhost, no
      dummy URLs, every URI actually resolves.
- [ ] Permissions minimal, each with a written justification a reviewer
      can verify; no permission requested "just in case".
- [ ] `sandbox_install_compatible: true` so reviewers can install in a
      sandbox; tested in sandbox and live, multiple roles.
- [ ] No hard-coded API keys anywhere in the app.

## Listing

- [ ] Subtitle ≤80 chars, plain value statement, no keyword stuffing.
- [ ] About ≤1000 chars: who we are, who it is for, what the app does;
      no unprovable claims ("world's best" fails review).
- [ ] Up to 3 key features, each title/description/screenshot aligned;
      screenshots ≥1600px wide, real UI in Dashboard context, no real
      customer data, no test-mode screenshots.
- [ ] Pricing honest and consistent with off-marketplace prices; never
      advertise free then require payment after install. Pricing page URL
      required for paid subscription.
- [ ] Privacy policy URL (company + app), support channel with response
      time, based-in location, English listing.
- [ ] Upgrade buttons route to our pricing page first, then Checkout.

## Review submission

- [ ] Public install URL from Settings tab (live mode), not the external
      test URL.
- [ ] Testing guidance covers every key feature plus onboarding, with
      recordings for complex flows; full-page view opening steps included
      if applicable.
- [ ] Test credentials for highest role, no 2FA (or reviewer-passable
      instructions), test data included if needed, no real accounts.
- [ ] Third-party OAuth (e.g. Google) fully verified — no "unverified app"
      screen for reviewers; scopes minimal.
- [ ] Post-install action defined (open app / full-page / onboarding /
      settings / external), settings view present if configuration exists.

## Payments readiness (applies even without Marketplace)

- [ ] Webhook signature verification + idempotency by event ID proven in
      sandbox; replaying an event changes nothing twice.
- [ ] Trial → intro → full price sequence proven with test clock.
- [ ] Failed payment path: dunning, grace, downgrade — decided and tested,
      not improvised during the first real failure.
- [ ] Refund/cancel policy written where customers can read it.
- [ ] Radar: trial ends 2027-01-22, then $0.05/screened transaction on
      Standard; decide Standard vs free Lite before that date.
- [ ] Tax: decide Stripe Tax on/off per product before first live charge.
- [ ] Secrets: restricted keys, vault custody, rotation owner named.
