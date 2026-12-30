# Localhost preview — remastered billing / usage / gear

Paste-whole, stop on failure:

```bash
cd ~/agentsam-sdk && git fetch origin fix/agentsam-apple-phase && git checkout fix/agentsam-apple-phase && npm install && npm --prefix packages/agentsam-settings run dev:preview
```

Open http://127.0.0.1:4173/?unit=usage&fixture=populated

- Gear icon in header opens Plan & Usage (modular settings trigger).
- Plans: Basic $29 / Grow $50 / Advanced $150 / Global $299 / Plus $1,000,
  3 days free, then $1/month × 3, AI usage provider cost + 10%.
- Token top-ups $8/$20/$40/$80. Checkout button disabled and truthful:
  checkout is not live yet, no charge will be made.
- Usage analytics: tokens / requests / spend / limit / errors / cache,
  host-verified only; unavailable never renders as zero.
- Agent mail inbox: Work surface MailSurface, folder counts + unread badge.

## Model pricing audit (2026-12-29)
- Authority: `agentsam_model_pricing` D1, migrations 1501/1502, reader
  `apps/local-studio/backend/worker/model-pricing.js` (fail-closed).
- Muse: wonder-1.0 $4/$20, spark-1.3 $1.25/$4.25, ember-1.1 $0.07/$0.35
  per 1M tokens, source dev.meta.ai pricing, verified 2026-12-22/28.
- OpenAI: gpt-6.3-astra $8/$40, gpt-6.2-sol $2/$10, gpt-6.1-terra $1/$5,
  official pricing page verified 2026-12-29, long-context tiers included.
- Unverified: any model absent from 1501/1502 falls back to SDK reference;
  treat as unverified until a dated row lands. No new migration in this
  slice (schema agreement rule).
- Main app preview: `cd apps/local-studio && npm run dev` →
  http://localhost:8080/admin/settings/usage and /admin/mail
  (live mail/usage data needs backends on 8787/8788; shell renders without).
- Pricing defects found, migration owed with Sam agreement (1503): contributor
  Spark variants dead since 2026-12-16 (discovery list fixed here; D1 picker
  rows still active), muse-ember-1.1 no D1 catalog row, Meta non-token pricing
  absent, ultrafast/background tiers not in spend bound (under-reserve risk),
  OpenAI usage capture ignores cache-write/service-tier/long-cache doubling.
  Dates re-verified 2026-12-29 in code; headline Muse/OpenAI rates correct.
