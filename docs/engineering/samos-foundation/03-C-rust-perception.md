# Lane C — assignment control

**Branch:** `samos/foundation-c-rust-perception`  
**Source baseline:** `abc11f61a514571f639fe5884d408bcc1c1540c6`  
**Status:** AWAITING FOUNDER APPROVAL — documentation only.

Read this complete brief and respond with the concise approval proposal; do not implement, mutate production, or publish until Sam explicitly approves your lane. The branch is already prepared; use it rather than branching again from main. Work in a separate worktree/checkout. Coordinate shared files through Agent F; never independently edit another lane's files.

**Founder clarification (2026-12-17):** ExecOS is an active service Worker and long-running VM-backed execution service. Its adapter label `execos-legacy` describes an existing implementation, not an obsolete product or permission to retire it. Preserve and repair its supported functionality alongside PTY_SERVICE, agentsamd, and provider-native runtimes. Do not delete bindings, rename persisted IDs, or replace transports merely because of the label. Remote Control is a plugin/connector, not the runtime owner. Verify actual capability support and preserve authority boundaries.

---

# Agent C — Rust resource perception

## Supplied findings
- Real workspace at `native/agentsam-machine/`: `core/`, `cli/`, checked-in Cargo.lock. `core/src/lib.rs:77–95` InspectOptions includes run_id, include_generated, externalize; 96–212 defines MachineReceipt, FileFact, source/content classification, provenance/cache. `inspect_path_with_options` (219+) canonicalizes target, supports single file or tree; `walk_directory` (322), `inspect_file` (439), symlink observation (472), `hash_file` (589) are existing machinery.
- `inspect_file` receives metadata separately, then opens/hash reads path and records relative `file:{rel}` ID, original size/mtime and calculated SHA. Identity is relative to receipt root; metadata/hash may describe different file observations under concurrent mutation. `hash_file` streams 64 KiB chunks, collects 64-byte prefix. It has no explicit cancellation or read budget in observed function. `normalize_resource_key` (63) is a lossy ASCII slug, not a globally unique identity.
- `core/src/bound.rs:30` externalizes/bounds receipt. `enrich.rs:12` enriches receipts, `assets.rs:20` enriches assets, `source_types.rs` existing classification index. Reuse them rather than adding a separate analyzer. Bounds on serialized output do not alone bound CPU/I/O. Existing CLI/subprocess interface and `src/sam/packs/cms/machine.js` are integration starting points; no evidence that another ABI is needed now.

## Proposed change set
C1. Keep current MachineReceipt/FileFact/classification and artifact/cache facilities. Strengthen source observation by deriving metadata and digest from the same opened object; detect changes during observation and represent uncertain/stale results explicitly. Ensure relative IDs are namespaced by authoritative resource/receipt context; do not use slug as globally unique identity. Coordinate canonical resource reference with A.
C2. Apply explicit bounded observation budget to traversal, hashing, enrichment, artifact generation and cancellation where supported; retain externalization. Avoid claiming complete analysis if truncation or failed reads occurred. Keep generated subtree summarization default. Verify cache reuse includes relevant source revision and classification/schema inputs. Do not redesign current cache/storage absent evidence.
C3. Keep Rust responsible for perception/classification, not general file mutation. Reuse approved Go/host authorization for access; a direct Rust read is not a substitute for a scoped grant. Establish existing CLI protocol as reference integration for Node/Python; propose ABI only if concrete measured requirement. Avoid duplicate classification algorithms across languages.

## Owned files
`native/agentsam-machine/core/src/{lib,bound,assets,enrich,frontend,liquid,source_types}.rs`, `core/contracts/source-types.v1.json`, `cli/src/main.rs`, existing Rust tests and manifests (lockfile only if required; no version bump). A owns `src/sam/packs/cms/machine.js` changes; E owns language consumers.

## Acceptance and commands
`cargo test --locked --manifest-path native/agentsam-machine/Cargo.toml`; `node --test test/integration/sam-machine-public-api.test.mjs test/registry/workspace-inspection.test.mjs` at integration. Add fixture tests for deterministic content and classification, identical relative paths in distinct roots, mutation while hashing, symlink policy, bounded output and bounded actual work, cache invalidation, partial evidence, identical consumer interpretation. Demonstrate no unauthorized reads. No blanket promise of stable ABI or native support across all platforms.

Dependency: A resource and receipt semantics, B/D scope enforcement, E integration. Respond with exact existing structs/functions to amend and test fixture plan for approval.

## Shared directive
- Before edits, respond with a short approval request: accept or correct the stated design, enumerate intended file changes, dependencies, test commands, and any genuinely unresolved decision. Do not repeat the supplied audit. Do not implement before Sam approves.
- Public SDK owner: `src/sam/client.js`; SamOS operation boundary: `src/sam/os.js`; runtime system authority: `packages/runtime-protocol`; portable contracts: `packages/agentsam-contracts`. Native engines implement computation. Remote Control is a plugin/tool projection, not runtime authority. ExecOS, PTY_SERVICE, agentsamd and provider-native implementations are eligible according to actual support and authenticated resource authority.
- Canonical filesystem operations are the 13 existing IDs in `packages/runtime-protocol/src/operations.js`: capabilities, list, search, stat, hash, preview, read, write, create, patch, rename, remove, mkdir (all `filesystem.` prefixed). Placement is context, not vocabulary. Distinguish permission grants from operations. A path base is never a trusted confinement grant.
- Do not create competing clients, registries, execution engines or redundant tables. Migrate, verify and remove superseded code; keep necessary compatibility only until consumers and persisted grants migrate. Preserve existing functionality, not all old code. No automatic permission widening, publication, deployment, version bumps, destructive cleanup or production mutations.
- A owns runtime-protocol/SamOS/contracts; B owns Go filesystem; C owns Rust Machine Core; D owns authority/catalog; E owns language and UI consumers; F owns integration and generated projections. Shared edits go through the owner. Worktrees branch from the approved SHA after approval. Use isolated temporary fixtures; never exercise destructive operations against real user files. Do not stop the running development daemon.
- Scope of audit: targeted source inspection and read-only D1 mapping query, not an exhaustive security audit or newly executed conformance suite. The preceding reconciliation suite passed 186 focused and 113 broader tests; one broader test skipped and the runtime-stop PID-file isolation test remained failing. Treat current behavior as source-backed, not end-to-end proven. Native scope, concurrent external writers and crash guarantees must be demonstrated rather than promised. No production mutation or new test execution occurred during preparation of these briefs.
