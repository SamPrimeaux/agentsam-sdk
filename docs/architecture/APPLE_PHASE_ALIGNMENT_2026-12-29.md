# AgentSam Apple Phase — Alignment Audit (2026-12-29)

Base: origin/main `335af32ee` (#1543). Branch: `fix/agentsam-apple-phase`.
Desktop is a method of using AgentSam, not a separate product. Download/install/account free; upsell inside app.

## Landed today / recent (verify before merge)
- #1538 Claude/Gemini/Grok/Meta unblocked under spend limits; settings dead ends repaired.
- #1539 D1 decides model prices + limits; spend limits editable in Settings.
- `1570933b5` AgentSam.app restored; model pricing authority reconciled.
- #1541 remote machines checkable/approvable/reboot-safe.
- #1544 email notifications every account, with/without own Resend.
- #1543 QR / 8-digit device connect from Settings.
- Migrations 1501/1502: `agentsam_model_pricing` authority, effective-dated rates, cache/fast/long-context columns.

## Models / keys / cost capture — current truth
- Price authority: D1 `agentsam_model_pricing` (1501/1502), consumed by `apps/local-studio/backend/worker/model-pricing.js`, `acp-spend-control.js`, `openai-usage-capture.js`.
- Wary: catalog vs pricing vs picker allowlist drift (Workers AI discovery=shown repair still owed); placeholder context windows; provider key repair must probe grant+scopes+fresh call, never badge=connected; usage parsers per provider shape (Responses vs chat) must capture input/output/cached/reasoning tokens or cost silently undercounts.
- Rule: failed calls not charged; estimate→reserve→settle actual; price rows effective-dated, never retro-bill; hard stop at cap/balance, no silent overage.

## Webhooks
- Existing: GitHub App webhooks, provider-webhooks + consumers, OpenAI webhooks, Resend/email lifecycle, agentsam_webhooks registry (1423).
- Wary: signature verification + idempotency key per provider event before any billing webhook; replay must not double-credit/double-charge.

## Payments — gap
- Stripe live products exist (Dec 24): Basic $29 / Grow $50 / Advanced $150 / Global $299 / Plus $1,000, intro coupons price−$1 repeating 3mo after 3-day trial, iAutodidact $19, ebook $29, AI Usage product (metered price blocked: Billing Meter must be created first).
- No Stripe/PayPal/Venmo/Google Pay wiring in local-studio yet; ecommerce-cms stripe (`apps/ecommerce-cms-agentsam/backend/store/stripe*.js`) is merchant storefront, not AgentSam subscriptions — do not conflate.
- Google Pay/Venmo ride Stripe Payment Element / PayPal checkout respectively; no separate direct APIs until provider choice agreed.

## Proposed schema (AGREEMENT REQUIRED — not in this PR)
Reuse spine first: `agentsam_agent_run` (tokens/cost), `agentsam_model_pricing`, account tables.
Propose only if audit proves missing: billing customer/subscription mirror, credit ledger, webhook event log — names/columns to agree with Sam before migration.

## Wary / repair before merging this phase
1. Billing Meter creation (Dashboard) before metered AI usage price.
2. Webhook signature + idempotency tests per provider.
3. Token/cost capture proof per provider with real calls, diff vs provider dashboard.
4. Key repair probes; revoked/expired key = truthful UI repair path, no dead unavailable.
5. Apple: signing/notarization, TCC grants tied to binary hash under ad-hoc signing, updater key custody, manifest version source-of-truth, brand isolation in tarball.
6. No publish/deploy from branch; clean synchronized main only.

## Stripe plugin + meter (2026-12-29)
- Verified `/opt/hatch/bin/stripe list-tools`: reviewed `stripe_api_write` ops include PostPrices/PostBillingPortal* but **no Billing Meter create operation**. Exact blocker: meter `agentsam_ai_usage_cents` cannot be created through Muse Stripe MCP connector; Dashboard/API-key route required, then $0.01/unit metered price on AI Usage `prod_Vs7hFgIbBNNxT7`, markup 10%.
- Prepared `packages/agentsam-stripe` (private, unversioned): canonical manifest, outbound OAuth client to Stripe MCP, single authorization, account-scoped, existing `agentsam_plugin_oauth_grants`/`agentsam_plugin_oauth_states`, truthful health probe, capability contract for sibling PayPal/Venmo/Google Pay adapters. Tests 2/2.
- Agreement still required before: any schema/migration, webhook secret custody, checkout wiring, version/publish.
