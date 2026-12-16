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
`AGENTSAM_MEMORY_PROJECTION_TARGET`; default `node_api_pgvector`,
`cloudflare_vectorize` and `none` available) — the projections table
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
