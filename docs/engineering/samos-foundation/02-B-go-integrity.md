# Lane B — assignment control

**Branch:** `samos/foundation-b-go-integrity`  
**Source baseline:** `abc11f61a514571f639fe5884d408bcc1c1540c6`  
**Status:** AWAITING FOUNDER APPROVAL — documentation only.

Read this complete brief and respond with the concise approval proposal; do not implement, mutate production, or publish until Sam explicitly approves your lane. The branch is already prepared; use it rather than branching again from main. Work in a separate worktree/checkout. Coordinate shared files through Agent F; never independently edit another lane's files.

**Founder clarification (2026-12-17):** ExecOS is an active service Worker and long-running VM-backed execution service. Its adapter label `execos-legacy` describes an existing implementation, not an obsolete product or permission to retire it. Preserve and repair its supported functionality alongside PTY_SERVICE, agentsamd, and provider-native runtimes. Do not delete bindings, rename persisted IDs, or replace transports merely because of the label. Remote Control is a plugin/connector, not the runtime owner. Verify actual capability support and preserve authority boundaries.

---

# Agent B — Native Go filesystem integrity

## Supplied findings
`apps/agentsam-go-worker/runtime/internal/fsapi/fsapi.go` implements the native filesystem. Lines 91–149 register authenticated HTTP handlers with body limit. Lines 158–219 explicitly implement ordinary OS path resolution; `base` is not containment. Existing tests explicitly require OS-wide access (`fsapi_test.go:53`), binary roundtrip (152), version/hash (120), patch uniqueness (172). Retain these. `hostpath/hostpath.go` manages executable PATH/environment, not a confinement implementation.

- 366–411: stat then `os.ReadFile`; size check can become stale, contents and metadata may refer to different observations. Text invalid UTF-8 denied; base64 supported.
- 415–469: preview streams an open file but computes version via separate `hashFile(path)`.
- 491–555 and 603–657: hash check separate from atomic replacement; patch unbounded `os.ReadFile`. 557–601 uses O_EXCL but writes directly to new destination. 695–751 checks no-clobber then renames. 753–783 recursive removal may have partial effects.
- 808–826: streaming SHA-256 with no explicit cancellation/budget. 829–853: temp in same directory, chmod, write, sync, close, rename; no parent-directory sync. `search.go:92,115–158,202–220` checks wall clock deadline, not request context.
- Node MCP `src/mcp/server/workspace.js:18–49` checks symlinks on caller machine and passes `base: grant.root` to selected runtime. This is not enforcement on remote filesystem. No proof that scoped execution is safe through this boundary.

## Proposed change set
B1. Extend existing fsapi execution authority to distinguish trusted machine-wide grants from genuinely confined grants. Use A/D's authenticated scope contract. Resolve/open resources at executing host with platform-appropriate safe rooted handle semantics; handle symlinks and concurrent path changes within policy. Never treat caller's base as authority. Preserve authenticated machine-wide OS semantics. Fail closed where confinement cannot be enforced. Avoid blanket prohibition of symlinks for machine-wide access.
B2. Use bounded reads through one opened handle; verify actual bytes and identity, not just pre-read stat. Bound patch and hash; respect request context/deadline. Preview metadata and content must refer to same observation or report instability. Search cancellation and partial results explicit.
B3. Retain existing SHA-256 and atomic replacement helper; enforce revision check and mutation serialization for managed concurrent operations. Test two writers with same expected revision. Distinguish external non-cooperating writers and platform-specific limits: do not promise unconditional cross-process CAS unless enforced. Explicitly handle create/no-clobber, rename collision, interrupted write and recursive partial effects. Preserve mode/metadata policy; verify crash-durability claims with supported OS semantics, including directory sync where appropriate. Avoid returning successful receipts for incomplete mutation.
B4. Fix existing stale-PID test isolation in `src/commands/runtime.js` and `src/lib/setup/runtime.js` via Agent A: supplied home/env must consistently determine PID-file path. Prior failure was file still exists after stop test; code used ambient env in pidPath. Verify with injected temporary environment, not the active daemon. If not in approved B ownership, submit exact patch request to A.

## Owned files
`apps/agentsam-go-worker/runtime/internal/fsapi/{fsapi.go,search.go,fsapi_test.go,search_test.go}`, existing native auth boundaries in `runtime/internal/localauth/` and `runtime/cmd/agentsamd/{main.go,auth.go,hostpath.go}` as required. Coordinate protocol adapter edits with A and policy with D. No new native runtime.

## Acceptance and commands
`cd apps/agentsam-go-worker/runtime && go test ./internal/fsapi ./internal/hostpath ./internal/localauth ./internal/execapi ./cmd/agentsamd`; add race tests where supported (`go test -race ./internal/fsapi`). Temporary fixture only: authorized machine read, confined authorized read, denied escapes and forbidden symlink access, size growth, binary and invalid UTF-8, concurrent revisions, cancellation, interrupted mutation, create/rename no-clobber, correct preview/hash identity, recursive partial failure. Test against OS capability limits honestly. A/F own `node --test test/cli/runtime-command.test.mjs` with isolated env.

Dependency: A contract and D trusted scope semantics; B may prepare native test fixtures immediately after approval. Respond with precise enforcement design, supported OS matrix and bounded changes, not a new audit.

## Shared directive
- Before edits, respond with a short approval request: accept or correct the stated design, enumerate intended file changes, dependencies, test commands, and any genuinely unresolved decision. Do not repeat the supplied audit. Do not implement before Sam approves.
- Public SDK owner: `src/sam/client.js`; SamOS operation boundary: `src/sam/os.js`; runtime system authority: `packages/runtime-protocol`; portable contracts: `packages/agentsam-contracts`. Native engines implement computation. Remote Control is a plugin/tool projection, not runtime authority. ExecOS, PTY_SERVICE, agentsamd and provider-native implementations are eligible according to actual support and authenticated resource authority.
- Canonical filesystem operations are the 13 existing IDs in `packages/runtime-protocol/src/operations.js`: capabilities, list, search, stat, hash, preview, read, write, create, patch, rename, remove, mkdir (all `filesystem.` prefixed). Placement is context, not vocabulary. Distinguish permission grants from operations. A path base is never a trusted confinement grant.
- Do not create competing clients, registries, execution engines or redundant tables. Migrate, verify and remove superseded code; keep necessary compatibility only until consumers and persisted grants migrate. Preserve existing functionality, not all old code. No automatic permission widening, publication, deployment, version bumps, destructive cleanup or production mutations.
- A owns runtime-protocol/SamOS/contracts; B owns Go filesystem; C owns Rust Machine Core; D owns authority/catalog; E owns language and UI consumers; F owns integration and generated projections. Shared edits go through the owner. Worktrees branch from the approved SHA after approval. Use isolated temporary fixtures; never exercise destructive operations against real user files. Do not stop the running development daemon.
- Scope of audit: targeted source inspection and read-only D1 mapping query, not an exhaustive security audit or newly executed conformance suite. The preceding reconciliation suite passed 186 focused and 113 broader tests; one broader test skipped and the runtime-stop PID-file isolation test remained failing. Treat current behavior as source-backed, not end-to-end proven. Native scope, concurrent external writers and crash guarantees must be demonstrated rather than promised. No production mutation or new test execution occurred during preparation of these briefs.
