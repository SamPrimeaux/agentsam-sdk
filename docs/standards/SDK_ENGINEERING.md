# SDK engineering standard

Scope: SDK development and release review only. Read the applicable canonical section, not every linked document. This page owns the engineering review checklist and maps domain requirements to existing owners; it is not a second architecture contract or an always-loaded prompt.

## Canonical engineering authorities

| Concern | Source of truth |
| --- | --- |
| SAM naming, system semantics, native interoperability, operation ownership | [SAM Kernel](../architecture/SAM_KERNEL.md) |
| Runtime selection, dispatch, adapter lifecycle | [Runtime Protocol](../architecture/AGENTSAM_RUNTIME_PROTOCOL.md) |
| Portability, artifact proof, repurposability | [Product lifecycle — global repurposability contract](../PRODUCT_LIFECYCLE.md#global-repurposability-contract) |
| Local runtime SQLite, persistence lifecycle, continuation, connected stores | [Storage architecture](../architecture/STORAGE.md) |
| App identity, independent delivery, manifest gates | [Application contract](../architecture/AGENTSAM_APPLICATION_CONTRACT.md) |
| Source identity, format adapter support, runtime capability proof | [Capability contract](../CAPABILITIES.md#scene-and-source-format-interoperability), [scene v2 readiness](../architecture/PRIMETECH_SCENE_V2_READINESS.md) |
| Schema ownership, cross-layer validation | [Schema authorities](../architecture/SCHEMA_AUTHORITIES.md) |
| Identity, credentials, consent | [Identity contract](../AUTH_IDENTITY_CONTRACT.md), [OAuth ownership](../architecture/identity-and-plugin-oauth-ownership.md) |
| Model/provider facts, exact selection, pricing and receipts | [Model contract](../../protocol/models/README.md) |
| Context composition, instructions and profiles | [Instruction architecture](../architecture/USER_GLOBAL_AGENT_INSTRUCTIONS.md), [context contracts](../CONTEXT.md) |
| Product inspection and verification | [Plugin/productization spine](../architecture/PLUGIN-PRODUCTIZATION-SPINE.md) |
| Git and release claims, acceptance, maintenance | [Delivery closure](DELIVERY_CLOSURE.md) |

## Owner-scoped development references

- InnerAnimalMedia-owned experience work follows the [Experience Standard](https://github.com/SamPrimeaux/inneranimalmedia/blob/main/docs/standards/INNERANIMALMEDIA_EXPERIENCE_STANDARD.md). This is not an unrelated customer default.
- For authored experiences, use the relevant `agentsam-experience-delivery` skill and approved project/brand guidance. The [proposed machinery-to-experience program](../plans/SAM_MACHINERY_TO_EXPERIENCE_2026-10-15.md) describes direction, not capability readiness. Machine correctness and source preservation precede creative mining; never transplant the owner brand to a generic package.
- For AgentSam-owned visual identity, use [the canonical brand assets](../../assets/brand/agentsam-gorilla/README.md) and its asset roles before recreating or distributing artwork.
- Run proportionate focused tests before required surface-specific gates. Align code, contracts, docs and tests; treat provider-reported usage as authoritative when available. Do not infer runtime support or release completion from a passing isolated test.
- Legitimate long work should use checkpoints, progress, explicit fallback and durable receipts, not arbitrary wall-clock termination.

## Engineering review — ship/block checklist

Apply relevant checks at design review and pre-ship PRs. Record a justified N/A for an inapplicable item; this is not startup context for unrelated tasks.

### 1. Data model and state drift

- [ ] Single canonical schema: define types, enums and validation once (OpenAPI, JSON Schema, Protobuf, Zod or equivalent); share or generate across backend, UI and CLI.
- [ ] Dual writes use a transactional outbox, queue or explicit reconciliation job.
- [ ] Each cached read has a documented TTL and invalidation trigger; users do not see stale state immediately after a write.
- [ ] Optimistic UI has tested rollback and user notification on failure.
- [ ] Multi-step mutation is transactional or has defined compensating cleanup.

### 2. API contracts and seam leaks

- [ ] No raw DB column names, ORM artifacts, join-table internals or stack traces exposed.
- [ ] Uniform naming, ISO-8601 UTC timestamps, cursor and response-envelope conventions.
- [ ] Validate bodies, query parameters and headers at the edge; malformed/unknown inputs fail with 400/422 before business logic.
- [ ] Additive or explicitly versioned changes preserve older desktop, mobile and CLI clients.
- [ ] One canonical behavior per job; compatibility endpoints delegate instead of independently drifting.

### 3. Auth, identity and cross-surface parity

- [ ] Backend enforces authorization/RBAC for every endpoint; hiding UI buttons is not enforcement.
- [ ] Tokens, scopes and workspace/org identity resolve consistently across client surfaces.
- [ ] Refresh authorized sessions without interrupting a user's action or losing unsaved input when possible; revocation and required reauthentication still apply.
- [ ] API keys, tokens and PII excluded from client bundles, logs, analytics and error payloads.

### 4. Error semantics and failure modes

- [ ] Consistent structured non-2xx errors: stable machine code, plain-language message, action or field where applicable, request ID.
- [ ] Accurate statuses: 400/422 input, 401 unauthenticated, 403 unauthorized, 409 conflict, 429 with Retry-After, 5xx server fault.
- [ ] All user-visible failures offer a recovery path (retry, reauthenticate, fix field, support reference).
- [ ] Third-party and service calls have applicable timeouts and graceful degradation; legitimate long-running work uses explicit lifecycle/progress.

### 5. Concurrency and network reality

- [ ] Create, billing and state-changing mutations use idempotency keys or natural unique keys.
- [ ] Suppress duplicate in-flight clicks and prevent out-of-order responses overwriting newer state.
- [ ] Shared concurrent edits use optimistic locking (ETag/version/updated_at) and 409 conflicts.

### 6. Cross-surface UX and operational readiness

- [ ] Loading, empty, partial and offline UI states intentionally handled.
- [ ] Expand-and-contract migrations: add, backfill, switch reads, drop later.
- [ ] Trace/request ID propagates from client through backend and downstream calls.
- [ ] Automated end-to-end checks cover primary success and failure journeys across the affected stack.

Sections 1–4 are hard release blockers. An unmet applicable item in sections 5–6 may ship only with a tracked follow-up and an explicit owner; never conceal known issues.
