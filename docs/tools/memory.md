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
pluggable (`MEMORY_PROJECTION_TARGETS` registry; worker override
`AGENTSAM_MEMORY_PROJECTION_TARGET`; default `cloudflare_vectorize`,
`node_api_pgvector` (opt-in) and `none` available) — the projections table
is a queue of named lanes, not one hardcoded destination.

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

## Cloudflare-native projection + relevance-gated retrieval (PR2)

D1 is the source of truth. Retrieval layers, cheapest first:

1. **Exact key** — `memory_key` lookup, always kept.
2. **Lexical (zero-config default)** — FTS5 virtual table
   `agentsam_memory_records_fts` (migration 1478, trigger-maintained),
   LIKE fallback before the migration lands. No integration, no
   embedding calls, no bill. Memory works fully at this layer.
3. **Semantic (when the platform provides it)** — our own Vectorize
   index `agentsam-memory-bge-m3-1024` (BGE-M3, 1024 dims, cosine),
   embeddings via the `AGENTSAM_WAI` Workers AI binding, with AI Gateway optional.
   Never a customer lane, never a legacy 1536 index.

Projection: commits enqueue `agentsam_memory_projections` rows
(default target `cloudflare_vectorize`; `node_api_pgvector` is a
legacy/explicit lane, `none` disables projection; worker override
`AGENTSAM_MEMORY_PROJECTION_TARGET`). The minute cron claims rows with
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

### Deployment embedding profile

The Cloudflare adapter defaults to direct Workers AI. Set
`AGENTSAM_MEMORY_AI_GATEWAY_ID` only to opt into an existing gateway.
An explicitly configured gateway failing is an error, never a silent
fallback to a different route.

The current deployment defaults are `AGENTSAM_MEMORY_EMBED_MODEL`
(`@cf/baai/bge-m3`), `AGENTSAM_MEMORY_EMBED_DIMS` (1024), and
`AGENTSAM_MEMORY_VECTORIZE_INDEX` (`agentsam-memory-bge-m3-1024`).
`AGENTSAM_MEMORY_VECTORIZE` is the Worker binding; its actual index must
match the configured profile. The consumer validates reported dimensions
and, when available, index name and metric. The profile identity includes
embedding provider, model, dimensions, metric and index. Projection
reuse and semantic recall reject a different or unstamped profile.

**Do not switch a populated embedding profile in place.** Provision a
separate compatible index and its metadata indexes, bind it explicitly,
and reproject eligible canonical text under the new profile. Existing
completed projection jobs do not automatically requeue on profile change;
the explicit reindex/cutover lifecycle still needs implementation. Older
unstamped vectors also require reprojection. No canonical memory identity
or content needs to change merely because the embedding model changes.
The current Worker implements the Cloudflare vector lane, not a generic
production pgvector connector. The backend registry and compatibility
lane names are not proof of interchangeable implementations.

Vectorize upsert/delete acceptance is asynchronous. A completed consumer
job currently records acceptance, not proof of search visibility; verify
the stored vector and retrieval independently before claiming a cutover.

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
