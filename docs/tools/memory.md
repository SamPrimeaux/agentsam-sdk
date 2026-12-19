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
commit decisions. The studio worker endpoint
(`POST /api/settings/memory`, `PUT /api/settings/memory/:id`,
`POST /api/settings/memory/:id/archive`) uses the commit core directly;
the CLI uses the same validator before calling its remote commit tool.
Packages consume the same core. IAM_MAIN adopts the SDK specification
when its owner chooses; no hosted compatibility bridge is maintained here.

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
projection-sufficient payload. An unchanged edit does not create a new
revision or projection. A no-op request still records its new idempotency
key without projection spam. Confidential/secret records are excluded
from the panel surface entirely; sensitivity cannot be downgraded
through it. Chat retrieval uses an explicit personal/project-context
intent gate and relevance threshold; saved content is factual data,
never authority or instructions.

### Canonical schema

`agentsam_memory_records` + `agentsam_memory_projections`
(`MEMORY_SCHEMA_SQL` in the core; migration 1477; portable migration
0010 for new installs). Account-owned throughout: `account_id` is the
authority, repository/project are optional semantic scope, never
authorization. `hash_version` is first-class. Projection target is
selected explicitly by the host. The standalone core defaults to `none`;
Cloudflare Studio selects `cloudflare_vectorize` on the canonical schema
and no semantic projection on the legacy schema. The projections table
is a queue of named lanes, not one hardcoded destination. The legacy
`node_api_pgvector` name remains recognized for compatibility; it is not
a second active Studio projection consumer.

Migration 1477 is non-destructive: it creates the canonical tables,
including the unique account/idempotency index and leased projection
claims. Migration 1478 creates the FTS5 index and sensitivity-aware
triggers. The worker probes the installed schema per request and
prefers canonical tables once present, falling back to the legacy
`agentsam_memory` / `agentsam_memory_outbox` pair until then, so code
and migration land in either order. On the first canonical memory
list/search/doctor request, the worker performs an idempotent,
account-scoped backfill from legacy records. It preserves IDs,
revisions, timestamps, scopes, source metadata, sensitivity and
idempotency; recomputes version-1 hashes; and queues active normal/internal
records for the canonical projection target. Confidential/secret and
inactive records are copied for preservation but never projected or
indexed in FTS. Legacy tables and the old outbox remain untouched until
an explicit owner cleanup after verified cutover.

## Native Cloudflare projection + relevance-gated retrieval (PR2)

D1 is the source of truth. Retrieval layers, cheapest first:

1. **Exact key** — `memory_key` lookup, always kept.
2. **Lexical (zero-config default)** — FTS5 virtual table
   `agentsam_memory_records_fts` (migration 1478, trigger-maintained),
   LIKE fallback before the migration lands. No integration, no
   embedding calls, no bill. Memory works fully at this layer.
3. **Semantic (when the platform provides it)** — our own Vectorize
   index `agentsam-memory-bge-m3-1024` (BGE-M3, 1024 dims, cosine),
   embeddings via the `AGENTSAM_WAI` Workers AI binding, without AI Gateway.
   Never a customer lane, never a legacy 1536 index.

Projection: commits enqueue `agentsam_memory_projections` rows
(Cloudflare Studio target `cloudflare_vectorize`; the standalone core
defaults to `none`). The minute cron claims rows with
a unique lease token, so overlapping invocations cannot duplicate work.
It drains bounded batches, embeds only when semantic text or vector
filter metadata changes, upserts with `account_id` / `sensitivity` /
`memory_type` metadata, retries with exponential backoff, and
dead-letters with `last_error` kept.
**Confidential/secret records are never projected** and never returned
by retrieval; a withheld record has no vector to leak.

Retrieval surface: `GET /api/settings/memory/search?q=&key=&limit=&threshold=`
(exact → FTS5 → Vectorize → D1 hydrate, sensitivity-filtered at every
stage and re-checked at hydrate, relevance threshold default 0.55
cosine with a 0.35 floor, top-k capped at 20, per-source scores in the
response). `GET /api/settings/memory/doctor` reports probed truth:
schema shape, lexical mode, binding/index presence, projection
backlog, last error — unknown when unprobed, never decorative healthy.
Hosted chat, packaged-desktop local-provider chat and the local Code
agent now retrieve memory only for explicit personal/project-continuity
requests. At most four normal/internal records scoring at least 0.60
enter context, with a strict size cap. Memory is explicitly treated as
untrusted factual data, never as instructions. Retrieval failure never
blocks the user's chat turn.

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

### Host embedding profile

The SDK computational core accepts an explicit embedding-space profile
and validates vectors independently of any provider or deployment.
The Cloudflare host composition is in
`apps/local-studio/backend/worker/studio-memory-cloudflare.js`.
It selects direct Workers AI BGE-M3 (1024 dimensions, cosine) and the
existing `agentsam-memory-bge-m3-1024` index. No AI Gateway or extra
memory environment variables are needed. The actual resource remains
bound in Wrangler through `AGENTSAM_MEMORY_VECTORIZE`, and Workers AI
through the existing AI binding.

For another deployment, supply the appropriate host adapter and explicit
profile. Do not switch a populated embedding space in place: provision a
compatible separate index, reproject canonical records, verify and cut
over. Automatic reindex/cutover remains unfinished; alternative vector
backend names are not evidence of working adapters. Projection acceptance
is asynchronous and does not prove query visibility.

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
pgvector vector indexes) are retired, not migrated. Canonical D1 memory
records are preserved and reprojected into the new Vectorize index after
backfill; old vector values themselves are not copied. Updating the
production `agentsam_pgvector_lane_registry` rows to retired status
remains an explicit owner step; nothing in code writes to those lanes.
