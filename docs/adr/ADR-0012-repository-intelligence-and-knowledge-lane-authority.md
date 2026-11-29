# ADR-0012: Repository Intelligence and Knowledge Lane Authority

**Status:** Proposed
**Date:** 2026-11-29

## Context

AgentSam has several related but non-identical repository-intelligence capabilities:

1. Live AST and resource inspection against the current working tree.
2. Persistent structural repository graphs and code relationships.
3. Repository knowledge generations containing source snapshots, chunks, symbols, edges, and receipts.
4. Semantic embedding and vector retrieval.

The architecture has evolved beyond a local-SQLite-only implementation. The SDK has SQLite, D1, and Postgres knowledge-store adapters; D1 became a first-class codebaseindex store in PR #760 (b09b7500a, 2026-11-22). The configuration validator accepts knowledge config versions 1 and 2, storage drivers sqlite, d1, and postgres, and separate retrieval lanes including Postgres/pgvector, Supabase/pgvector, and Cloudflare Vectorize.

However, the adapters and discovery/execution surfaces have not kept one consistent contract:

- src/commands/codebaseindex.js and src/commands/knowledge.js route D1, while the local execution path in src/commands/autorag.js opens only SQLite/Postgres and refuses a selected non-local lane. Its separate hosted Supabase/Node API route does not share the D1 project-store adapter.
- protocol/knowledge/index-config.schema.json still describes version 1 and omits D1 even though the runtime validator accepts version 2 and D1.
- src/knowledge/runtime-discovery.js does not expose the full configured D1/Postgres knowledge-store selection as a first-class runtime lane.
- src/knowledge/store-discovery.js discovers Wrangler D1 bindings as application resources; resolveD1Storage can select a binding explicitly, but discovery and selection are not presented as one complete authority model.
- src/knowledge/engine.js can upsert vectors to Cloudflare Vectorize during indexing, while retrieve() ranks through store.rankVectors() or vectors cached in the generation store. It does not currently invoke a matching Vectorize query adapter.
- protocol/knowledge/LIFECYCLE.md still describes D1 application bindings as unavailable to the knowledge adapter, a statement made stale by the D1 store implementation.

The result is not that remote storage is wholly absent. The problem is that live inspection, persistent storage, vector indexing, retrieval, and authorization are only partially joined. The same account/workspace remote resource environment is shared by Desktop, CLI, hosted Work, and Local Studio; a machine-local cache must not split that common project view or become a competing source of truth.

## Decision

### 1. Preserve separate source and storage planes

| Plane | Responsibility | Authority |
| --- | --- | --- |
| Live source/AST | Current files, symbols, syntax, and dirty working-tree evidence | Current authorized repository checkout |
| Structural graph | Persistent file/symbol/dependency relationships and repository graph metadata | Explicitly selected relational/graph store or hosted AgentSam graph service |
| Knowledge generation store | Versioned source snapshots, chunks, symbols, edges, caches, and index receipts | Explicitly selected SQLite, D1, or Postgres adapter |
| Semantic vector lane | Embedding vectors and similarity retrieval | Explicitly selected compatible vector backend |
| Runtime/session state | Agent sessions, plans, approvals, execution receipts | Project runtime store, independent of application data |

Live AST must remain useful without a database. Persistent graph and knowledge stores must add durable, cross-session retrieval without becoming a requirement for reading the current working tree.

D1 is a relational storage option and may also host structural graph/control-plane records. It is not synonymous with a vector-search service. Postgres/pgvector and Cloudflare Vectorize are vector capabilities, not substitutes for application identity or project configuration.

The selected remote knowledge and resource environment is shared across authorized execution surfaces for the same account/workspace/project. Desktop and CLI may run locally, but must address the same remote D1 database IDs, R2 objects, and knowledge resources as hosted Work and Local Studio. Local indexes/caches are performance or offline aids, not independent authorities that silently diverge from the shared remote project state.

### 2. Storage and vector selection are separate decisions

knowledge.storage.driver selects where generation metadata, source snapshots, chunks, symbols, edges, and reusable cache records live.

knowledge.lane.backend selects how semantic retrieval is performed. A storage driver must not imply a vector backend, and a vector backend must not silently change the generation store.

The supported configuration should explicitly describe provider, resource/binding, environment, schema/table where applicable, embedding model/revision/dimensions, metric, repository scope, and authenticated account/project ownership. Secrets are injected by the authorized host or secure local credential store, never stored in the project manifest.

### 3. Discover and reuse before creating

Discovery must report configured resources separately from connected, authorized, selected, executable, and verified resources.

An existing project-selected D1, Postgres, Supabase, or Vectorize resource must be preserved. AgentSam must not silently replace it with .agentsam/knowledge/index.sqlite, create a duplicate index, migrate data, or mirror records between stores.

A new offline/local-only project may choose SQLite as its initial knowledge store. That default is not permission to override a resource already selected by the project or user.

### 4. Never silently fall back from an explicit selection

If a selected remote store or vector backend is unavailable, return a structured failure with the selected resource and missing authorization/configuration. Do not report local execution as successful on behalf of the selected remote backend.

A discovered resource is not automatically selected. A selected resource is not automatically authorized. A successful index write is not proof that semantic retrieval used the intended vector backend.

### 5. OAuth-granted capabilities determine the available database operations

A connected database is not inherently read-only. The operation surface must reflect the effective provider/host grant the user actually authorized:

- Read grants expose listing, schema inspection, and query operations.
- Read/write grants expose supported mutations, inserts/updates, and deletes as well as reads.
- A read/write grant must not be silently downgraded to read-only by an AgentSam client or adapter.
- The effective permission is the intersection of the provider's actual resource grant, the AgentSam host/MCP grant, and the target tool's resource policy. A broad grant in one layer must not manufacture permission missing from another.
- Apply the provider/tool's existing SQL and resource invariants. Do not add a second blanket approval gate merely because an operation writes when the OAuth/client permission UI already obtained the user's read/write consent. Additional confirmation is appropriate only where a distinct resource or operation policy explicitly requires it.
- A read-only convenience command is not a policy ceiling for the complete database integration.

The current SDK bridge separates `agentsam_cf_d1_list` and `agentsam_d1_query` from `agentsam_d1_write` and `agentsam_d1_delete`. Its native MCP OAuth path uses the application-level `iam:agent` write scope (`agentsam mcp connect inneranimalmedia --write`) to advertise write-capable MCP tools; the MCP server also classifies tool access and applies D1 SQL/workspace/write-contract guards. Important distinction: `iam:agent` is the AgentSam MCP tool-write grant, not by itself proof that a separate Cloudflare provider OAuth connection granted every D1 permission. The host must intersect both grants whenever the selected resource is accessed through a provider-specific OAuth connection.

The local `agentsam db query` command in the CLI worktree deliberately accepts only `SELECT` and `EXPLAIN`; that is a narrow query helper. The bridge already has separate write/delete tools, but the current `agentsam db` command path does not yet provide matching write-command parity. Add that path by routing to the existing authorized MCP operations rather than weakening the read-only query helper or inventing a parallel SQL engine. Desktop, CLI, hosted Work, and Local Studio must expose the same effective read/write operations for the same shared remote resource when their respective authorized connections carry equivalent grants. Never infer write permission from account identity, a connected token alone, or a project manifest.

### 6. Retrieval must preserve provenance and freshness

Every persistent generation and retrieval result must retain repository identity, scope, source hashes, revision/branch evidence where available, embedding profile, generation identity, and source path/line references.

Live working-tree evidence and indexed evidence must be distinguishable. A stale generation must not be presented as current source truth. Structural retrieval and semantic retrieval may be composed, but their provenance and backend must remain visible.

### 7. Keep account and repository scope explicit

Account identity comes from authenticated host context. Repository identity comes from the project manifest or a portable repository identity resolver. Workspace and project keys may further scope a lane, but must not be treated as interchangeable with account identity.

The same repository and project, when opened through AgentSam Desktop, CLI, hosted Work, or Local Studio under the same account/workspace, must resolve the same canonical remote resource IDs and active knowledge generations. A local cache may accelerate or temporarily stage access; it is not a separate cross-surface authority and must not silently diverge from the shared remote environment.

## Consequences

- The public knowledge configuration schema must catch up with the runtime contract, including version 2 and D1 where supported.
- codebaseindex, knowledge, and autorag must share the same store resolver and fail-closed selection semantics.
- Runtime discovery must surface the selected generation store and vector lane, including D1 and configured Postgres/Supabase resources.
- Vectorize must have a verified query path before the system describes it as an active semantic retrieval backend; indexing/upsert alone is insufficient.
- The older knowledge lifecycle and discovery documents need a dated reconciliation against PR #760 and the current implementation.
- Tests must cover selected-remote failure, no silent SQLite fallback, D1 generation persistence, Postgres ranking, Vectorize upsert and query, account/repository isolation, and stale-generation reporting.
- No single database is made mandatory for every unrelated application, customer, or repository; however, the selected account/workspace/project resource environment must remain consistent across all authorized AgentSam surfaces.
- Read-only `agentsam db query` remains a useful safe query helper, but it must not be mistaken for the complete authorized D1 capability surface.

## Implementation gaps observed on 2026-11-29

| Gap | Current evidence | Required follow-through |
| --- | --- | --- |
| Schema drift | Runtime accepts v2 and D1; published schema remains v1 with sqlite/postgres only | Publish and test the matching v2 schema while preserving v1 compatibility |
| Store-routing drift | codebaseindex/knowledge support D1; autorag local execution does not share that D1 routing, while hosted Supabase execution is a separate path | One shared store resolver and explicit hosted adapters |
| Incomplete discovery | Runtime discovery does not report all selected D1/Postgres knowledge stores | Report observed/configured/authorized/selected/executable/verified states |
| Vectorize retrieval | Indexing has an upsert path; retrieve() has no Vectorize query adapter | Implement and verify query parity before claiming Vectorize retrieval |
| CLI write parity | `agentsam db query` accepts only SELECT/EXPLAIN; the bridge separately defines D1 write/delete tools and gates their discovery on the AgentSam MCP `iam:agent` scope | Expose the existing authorized write/delete tools through the CLI database workflow; intersect MCP and provider grants; do not broaden the read-only query helper or suppress authorized writes |
| Grant parity | `iam:agent` is an AgentSam MCP tool-write scope, not proof of a separate Cloudflare provider grant | Enforce the intersection of provider resource scopes, host/MCP grants, and tool-level resource policy on every surface |
| Write-tool classification | D1 mutation and delete tools must both be classified as write access at the MCP server | Add tests proving read-only grants cannot invoke either tool and read/write grants can invoke both when provider policy allows |
| Cross-surface resource continuity | Local CLI reads its `~/.agentsam/mcp` connection while standalone Local Studio must own a separate connection boundary | Resolve the same remote account/workspace resource IDs from each host's own authorized connection |
| Stale architecture notes | Knowledge lifecycle still says the D1 adapter is not available | Reconcile historical design notes with the shipped D1 adapter |

## Rejected alternatives

- Treating all repository intelligence as a local SQLite feature.
- Treating one global D1, Postgres, or Vectorize resource as mandatory for every project.
- Treating D1 relational storage and Vectorize similarity search as the same capability.
- Automatically adopting every detected resource without explicit selection and authorization.
- Silently falling back to local SQLite when a selected remote resource fails.
- Treating an indexed snapshot as fresher than the current authorized working tree.
- Imposing a blanket read-only ceiling when the user has authorized read/write access; the operation surface must follow the intersection of provider grant, host/MCP grant, and resource policy.
- Treating the AgentSam MCP `iam:agent` scope as a substitute for a provider-specific Cloudflare D1/R2 permission grant.

## References

- Knowledge config validator: ../../src/knowledge/config.js
- Knowledge engine: ../../src/knowledge/engine.js
- Store discovery: ../../src/knowledge/store-discovery.js
- Runtime discovery: ../../src/knowledge/runtime-discovery.js
- D1 knowledge store: ../../src/knowledge/stores/d1.js
- Codebaseindex command: ../../src/commands/codebaseindex.js
- Autorag command: ../../src/commands/autorag.js
- Knowledge config schema: ../../protocol/knowledge/index-config.schema.json
- Knowledge lifecycle: ../../protocol/knowledge/LIFECYCLE.md
- Canonical discovery architecture: ../architecture/AGENTSAM-CANONICAL-DISCOVERY-FIRST-SLICE.md
- Live AST and resource graph: ../architecture/LIVE_AST_AND_CREATIVE_RESOURCE_GRAPH.md
- Guided Codebaseindex path: ../architecture/CODEBASEINDEX_GUIDED_PATH.md
- MCP D1 bridge: ../../src/capabilities/mcp-d1-bridge.js
- MCP OAuth connection and write-scope resolver: ../../src/mcp/oauth-connection.js
- MCP connection command: ../../src/commands/mcp.js
- Connected D1 CLI command: ../../src/commands/db.js
