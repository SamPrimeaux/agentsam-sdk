# Customer onboarding (what the user does)

Written so support, docs, and the in-app copy all say the same thing.
Anything marked Not built must not be promised to a customer yet.

## Getting in (Live policy, wiring Not built)

1. Download/install AgentSam — free. Desktop is one method of using
   AgentSam, not a separate product.
2. Create an account — free. Sign in (Google lane captures the account).
3. Use the full product experience. No paywall before entry; upgrade
   prompts appear inside the application only.

## Trial and intro pricing (products Live, checkout Not built)

1. Pick a tier inside the app: Basic $29/mo, Grow $50, Advanced $150,
   Global $299, Plus $1,000 (baseline; may fluctuate).
2. 3 days free, full experience — built so a friend or potential investor
   can evaluate the real thing, not a demo.
3. Then $1/month for 3 months (intro coupon applied automatically).
4. Then the tier price monthly. AI usage is billed separately at provider
   cost plus a minimal markup (see ai-usage-billing.md), with caps and
   alerts so there are no surprise bills.
5. Manage or cancel anytime in the billing portal; cancelling stops the
   next renewal, access runs to period end.

iAutodidact Learning ($19/mo baseline) and the ebook ($29 one-time) follow
the same checkout/portal path once wired.

## Connecting their own Stripe (Not built — two different meanings)

Say which one you mean; customers will not know the difference.

A. "Manage my Stripe from AgentSam" (Stripe MCP plugin): click Connect,
approve once on Stripe's authorization page, done. AgentSam can then read/
manage that Stripe account through agent tools. Disconnect anytime;
disconnecting revokes the grant.

B. "Sell my products through AgentSam" (Connect): click Connect with
Stripe, create or link their Stripe account through Stripe-hosted
onboarding (identity/bank details go to Stripe, never to us), return to
AgentSam. Their products/payments then run on their connected account;
payouts go to their bank on Stripe's schedule. If they later disconnect,
their Stripe account keeps working standalone; we lose access.

Post-install expectation (Stripe Apps pattern, applies to both): after
connecting, land the user in an onboarding checklist inside the app —
what is connected, what still needs doing (e.g. finish bank details),
and a clear next action. Never a dead "unavailable" state: every state
offers click, connect, or repair.

## Support answers (until wiring lands)

- "Can I try it free?" Yes: free install/account, 3-day full trial,
  $1/mo × 3 intro.
- "Will AI usage surprise-bill me?" No silent overage: usage is metered
  from actual provider cost plus minimal markup, with caps/alerts.
- "Do you hold my card/bank details?" No. Stripe collects them; we never
  see card numbers.
