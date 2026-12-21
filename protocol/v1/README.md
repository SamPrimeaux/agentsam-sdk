# AgentSam protocol v1

The one home for the grammar every v1 resource shares. Handlers import from
`index.mjs`; they do not carry their own header names or limits.

| Concern | Source of truth | Behaviour |
|---|---|---|
| List envelope | `schemas/list.v1.schema.json`, `schemas/list-query.v1.schema.json` | `object=list`, `data`, `first_id`, `last_id`, `has_more`; `limit` 1-100 (20), `order` asc/desc (desc), `status` active/archived (both by default), `metadata[key]=value` filters. `last_id` as `after` returns the next page. Empty page: `first_id` and `last_id` are null. |
| Metadata | `schemas/metadata.v1.schema.json` | Up to 16 string pairs, key 1-64, value up to 512. Omit preserves, `{}` clears, any other object replaces all. |
| Idempotency | `IDEMPOTENCY`, `withIdempotency` | `Idempotency-Key` 1-256 on every create. Same key and body replays the original; same key, different body is a 409. |
| Beta gate | `BETA`, `requireBeta` | `AgentSam-Beta: agents=v1`; absent header is a 400 naming the header. |
| Errors | `v1Error`, `CONSTRAINTS` | Built on `@inneranimalmedia/agentsam-errors`. 400 names `field` and `constraint`; 401/403 key class; 404; 409; 429 for spend and rate limits. Secrets are redacted. |

Tests: `node --test test/integration/protocol-v1-conventions.test.mjs`.
