# Memory

Agent Sam's own memory commit/search/save/manager surface — semantic memory, not to be confused with this assistant's own memory system.

**4 tools** in this domain.

## `memory` (1)

- **`agentsam_memory_commit`** (Memory Commit) — Canonical Agent Sam memory commit (D1 SSOT + projection outbox). Returns memory_id, revision, content_hash, semantic_ready, and projection receipts. Use dry_run to validate. Prefer this over agentsam_memory_manager.

## `memory.manager` (1)

- **`agentsam_memory_manager`** (Memory Manager (compat)) — COMPATIBILITY adapter only. Prefer agentsam_memory_commit / agentsam_memory_search. Routes through IAM_MAIN canonical hybrid/commit — not the legacy standalone Supabase vector lane.

## `memory.search` (1)

- **`agentsam_memory_search`** (Memory Search) — Hybrid semantic memory search via IAM_MAIN (exact → Vectorize → pgvector → lexical → D1 hydrate). Returns memory_id/revision/content_hash and suppresses low-score noise.

## `memory.write` (1)

- **`agentsam_memory_save`** (Memory Save) — Canonical memory save (same commit path as agentsam_memory_commit with eager=false). Still enqueues outbox; projections retry on hourly cron.

## SDK-canonical commit core and schema (PR1b)

The SDK is canonical for memory. One shared core —
`src/memory/commit.js` — owns validation, the hash specification, and
commit decisions; the studio worker endpoint
(`POST /api/settings/memory`, `PUT /api/settings/memory/:id`,
`POST /api/settings/memory/:id/archive`) and the CLI are consumers, not
second copies. Packages consume the same core. IAM_MAIN adopts the SDK
specification when its owner chooses; no compatibility bridges are
maintained for it here.

### Hash specification, version 1

- `content_hash = sha256_hex("agentsam-memory/content/v1\n" + canonical)`
  where `canonical = JSON.stringify([memory_key, memory_type, title,
  content, summary, tags, sensitivity])`, null title/summary as `""`,
  tags sorted lexicographically, strings exactly as stored (validation
  trims before storage).
- `semantic_hash = sha256_hex("agentsam-memory/semantic/v1\n" + normalized)`
  where `normalized` is title, summary, and content joined by newlines,
  Unicode NFKC, lowercased, whitespace runs collapsed to one space,
  trimmed. Cosmetic edits keep the same semantic identity.
- Every write records the hash version (`hash_version` column on the
  canonical schema, `metadata_json.hash_version` on legacy), so future
  algorithm changes never silently invalidate rows.

Commit semantics: validation follows the schema CHECK (six memory
types), idempotency keys replay as no-ops and conflict on reuse with
different content, unchanged edits return the current revision without
projection spam, every real change increments `revision` and enqueues
one projection row (`upsert`, or `deactivate` on archive) with a
projection-sufficient payload. Confidential/secret records are excluded
from the panel surface entirely; sensitivity cannot be downgraded
through it. Retrieval into chat is a separate, relevance-gated step —
never blind injection.

### Canonical schema

`agentsam_memory_records` + `agentsam_memory_projections`
(`MEMORY_SCHEMA_SQL` in the core; migration 1476; portable migration
0010 for new installs). Account-owned throughout: `account_id` is the
authority, repository/project are optional semantic scope, never
authorization. `hash_version` is first-class. Projection target is
pluggable (`MEMORY_PROJECTION_TARGETS` registry; worker override
`AGENTSAM_MEMORY_PROJECTION_TARGET`; default `cloudflare_vectorize`,
`node_api_pgvector` (opt-in) and `none` available) — the projections table
is a queue of named lanes, not one hardcoded destination.

Migration 1476 is non-destructive: it only creates the canonical
tables. The worker probes the installed schema per request and prefers
canonical tables once present, falling back to the legacy
`agentsam_memory` / `agentsam_memory_outbox` pair until then, so code
and migration land in either order. Legacy rows are not carried —
archiving the legacy tables is a separate, explicit, owner-run step
after cutover, e.g. renaming them to `agentsam_memory_legacy_archive`
once the canonical tables are verified live. Nothing in code paths
drops production data silently.

## Cloudflare-native projection + relevance-gated retrieval (PR2)

D1 is the source of truth. Retrieval layers, cheapest first:

1. **Exact key** — `memory_key` lookup, always kept.
2. **Lexical (zero-config default)** — FTS5 virtual table
   `agentsam_memory_records_fts` (migration 1477, trigger-maintained),
   LIKE fallback before the migration lands. No integration, no
   embedding calls, no bill. Memory works fully at this layer.
3. **Semantic (when the platform provides it)** — our own Vectorize
   index `agentsam-memory-bge-m3-1024` (BGE-M3, 1024 dims, cosine),
   embeddings via the `AGENTSAM_WAI` Workers AI binding + AI Gateway.
   Never a customer lane, never a legacy 1536 index.

Projection: commits enqueue `agentsam_memory_projections` rows
(default target `cloudflare_vectorize`; `node_api_pgvector` remains
registered for explicit opt-in, `none` disables projection; worker
override `AGENTSAM_MEMORY_PROJECTION_TARGET`). The minute cron drains
the queue in bounded batches — embed on the commit side only, upsert
with `account_id` / `sensitivity` / `memory_type` metadata, bounded
retries with exponential backoff, dead-letter with `last_error` kept.
**Confidential/secret records are never projected** and never returned
by retrieval; a withheld record has no vector to leak.

Retrieval surface: `GET /api/settings/memory/search?q=&key=&limit=&threshold=`
(exact → FTS5 → Vectorize → D1 hydrate, sensitivity-filtered at every
stage and re-checked at hydrate, relevance threshold default 0.55
cosine with a 0.35 floor, top-k capped at 20, per-source scores in the
response). `GET /api/settings/memory/doctor` reports probed truth:
schema shape, lexical mode, binding/index presence, projection
backlog, last error — unknown when unprobed, never decorative healthy.
Wiring retrieval into chat prompt assembly is a separate step and
stays relevance-gated when it lands; nothing injects blindly.

Backend contract: every projection/retrieval backend implements
`{ name, health, upsert, query, delete }` (`MEMORY_BACKENDS` in
`src/memory/retrieval.js`) and must pass the contract suite
(`test/unit/memory-retrieval.test.mjs`; fakes in CI, labeled as such —
live proof is required before a backend is advertised). External
backends (Supabase/Postgres pgvector) are opt-in only; users are never
pressed to add an integration for core memory.

Cost shape: D1 + FTS5 free at memory scale; Vectorize storage/query
and Workers AI embedding neurons are rounding errors at account-memory
volume (embed on commit, batched on cron; query embedding only when a
search actually runs). No external embedding API, no bridge service.

### One-time index setup (owner-run)

```bash
wrangler vectorize create agentsam-memory-bge-m3-1024 --dimensions=1024 --metric=cosine
wrangler vectorize create-metadata-index agentsam-memory-bge-m3-1024 --property-name=account_id --type=string
wrangler vectorize create-metadata-index agentsam-memory-bge-m3-1024 --property-name=sensitivity --type=string
wrangler vectorize create-metadata-index agentsam-memory-bge-m3-1024 --property-name=memory_type --type=string
```

Until the index exists, code degrades truthfully: lexical retrieval
works, projection rows stay queued, doctor reports semantic
unavailable with the backlog count.

### Retired lanes

`pgv_memory_gemini2_1536` and `pgv_memory_1536` (Gemini/OpenAI 1536
pgvector memory lanes) are retired, not migrated — old memories are
not carried. Updating the production `agentsam_pgvector_lane_registry`
rows to retired status is an explicit owner step; nothing in code
writes to those lanes.
