# Lane E — assignment control

**Branch:** `samos/foundation-e-consumers`  
**Source baseline:** `abc11f61a514571f639fe5884d408bcc1c1540c6`  
**Status:** AWAITING FOUNDER APPROVAL — documentation only.

Read this complete brief and respond with the concise approval proposal; do not implement, mutate production, or publish until Sam explicitly approves your lane. The branch is already prepared; use it rather than branching again from main. Work in a separate worktree/checkout. Coordinate shared files through Agent F; never independently edit another lane's files.

**Founder clarification (2026-12-17):** ExecOS is an active service Worker and long-running VM-backed execution service. Its adapter label `execos-legacy` describes an existing implementation, not an obsolete product or permission to retire it. Preserve and repair its supported functionality alongside PTY_SERVICE, agentsamd, and provider-native runtimes. Do not delete bindings, rename persisted IDs, or replace transports merely because of the label. Remote Control is a plugin/connector, not the runtime owner. Verify actual capability support and preserve authority boundaries.

---

# Agent E — Node/Python/MCP/UI consumer migration

## Supplied findings
- `src/capabilities/workspace-files.js:11–168` independently implements scope/read/write/list/search/stat/patch/remove, bound at `src/agent/capability-adapter.js:116–122`. Node uses 512 KiB text-oriented limits and protected names; these are real policy semantics, not disposable implementation details.
- `python/agentsam_sdk/runtime/native.py:122–160` independently resolves paths; read (160–187) uses UTF-8 replacement decoding, list (188), stat (254), write/atomic helper (281–360), patch (373), remove (400). Distinct semantics from Go's strict text/base64 contract. Native dispatch `670–695,741–752`; `python/agentsam_sdk/client.py:401,510` sync/async invoke. Python MCP (`mcp/server.py:48–58`) restricts operation IDs to workspace.read/stat/list. Existing fixture `protocol/runtime/workspace-fs.conformance.v1.json` exercises shared Node/Python confined behaviors, not full Go coverage.
- `src/mcp/server/workspace.js:18–49` local lstat checks then remote base; 52–104 already calls canonical filesystem.read/stat/list and adapts result. Preserve useful transport and shaping, replace caller-side-only enforcement with B/D trusted runtime scope.
- IDE already sends selected connection and canonical IDs to `/api/work/ide/runtime/operation` (`apps/local-studio/frontend/src/lib/work/remote-ide-workspace.ts:54–59`). 73–82 derives write/create/rename/remove/search/git availability from discovered operations; 86+ lists, 108+ reads. Do not rebuild UI or invent a remote filesystem API. `remote-files-source.tsx` consumes it.

## Proposed change set
E1. Make Node and Python public surfaces consume canonical filesystem IDs and shared contract, using A's existing runtime client/portable native interface. Python must run independently of full Node/Studio install. Retain text/binary compatibility at adapters only; normalize errors and actual byte counts. No reimplementation of hashing/mutation/confinement in public SDK. If installed native executor absent, explicit unavailable or a proven equivalent supported implementation; do not silently fall back to an insecure executor.
E2. Migrate MCP wrappers and legacy workspace consumers to canonical IDs, keep exact grant and bounds. Old projections may adapt old return shapes only as approved compatibility, never route independently. Coordinate D on names/scope and B on native behavior; remove direct Node/Python file executors only after canonical confined parity and package usability tests.
E3. Retain existing IDE transport, capability gating and selected-connection behavior; adapt to canonical request/receipt as needed. Validate same resource operations in local and remote with isolated fixture. Avoid changing visual shell, design/knowledge clients or unrelated app behavior in this batch.
E4. Reuse shared fixture, add canonical and native coverage. Identify old schema/error names required by actual consumers and coordinate A/D migration. A missing native executable is an actionable compatibility issue, not reason to add another file API.

## Owned files
`python/agentsam_sdk/{client.py,runtime/contract.py,runtime/native.py,mcp/server.py}` and Python tests; `src/mcp/server/{workspace.js,studio-host.js}`, `src/capabilities/workspace-files.js` removal coordinated with D, `src/cli/command-catalog.js` as needed; `apps/local-studio/frontend/src/lib/work/{remote-ide-workspace.ts,remote-runtime-files.test.ts}`, `components/workbench/remote-files-source.tsx`. Do not edit A's public client/runtime schema or D's capability definitions directly.

## Acceptance and commands
`node --test test/cli/mcp-native-workspace.test.mjs test/registry/workspace-files.test.mjs`; `cd python && python -m pytest tests/test_native_runtime.py tests/test_public_client.py tests/test_mcp_server.py tests/test_bridge_policy.py` (use repository's configured environment; pytest availability not verified); F runs frontend existing runner against remote-runtime-files.test.ts. Verify text and base64 bytes/hash equivalence, UTF-8 failure, denied scoped paths, explicit unavailable runtime, version conflict, list/search truncation, selected connection fidelity, file edit/list/read on temporary fixtures and standalone Python installation. Remove old executors only after parity.

Dependency: A/B/D approved contracts and enforcement, C perception interface if relevant. Return concrete consumer changes and deletion gates for approval, not another survey.

## Shared directive
- Before edits, respond with a short approval request: accept or correct the stated design, enumerate intended file changes, dependencies, test commands, and any genuinely unresolved decision. Do not repeat the supplied audit. Do not implement before Sam approves.
- Public SDK owner: `src/sam/client.js`; SamOS operation boundary: `src/sam/os.js`; runtime system authority: `packages/runtime-protocol`; portable contracts: `packages/agentsam-contracts`. Native engines implement computation. Remote Control is a plugin/tool projection, not runtime authority. ExecOS, PTY_SERVICE, agentsamd and provider-native implementations are eligible according to actual support and authenticated resource authority.
- Canonical filesystem operations are the 13 existing IDs in `packages/runtime-protocol/src/operations.js`: capabilities, list, search, stat, hash, preview, read, write, create, patch, rename, remove, mkdir (all `filesystem.` prefixed). Placement is context, not vocabulary. Distinguish permission grants from operations. A path base is never a trusted confinement grant.
- Do not create competing clients, registries, execution engines or redundant tables. Migrate, verify and remove superseded code; keep necessary compatibility only until consumers and persisted grants migrate. Preserve existing functionality, not all old code. No automatic permission widening, publication, deployment, version bumps, destructive cleanup or production mutations.
- A owns runtime-protocol/SamOS/contracts; B owns Go filesystem; C owns Rust Machine Core; D owns authority/catalog; E owns language and UI consumers; F owns integration and generated projections. Shared edits go through the owner. Worktrees branch from the approved SHA after approval. Use isolated temporary fixtures; never exercise destructive operations against real user files. Do not stop the running development daemon.
- Scope of audit: targeted source inspection and read-only D1 mapping query, not an exhaustive security audit or newly executed conformance suite. The preceding reconciliation suite passed 186 focused and 113 broader tests; one broader test skipped and the runtime-stop PID-file isolation test remained failing. Treat current behavior as source-backed, not end-to-end proven. Native scope, concurrent external writers and crash guarantees must be demonstrated rather than promised. No production mutation or new test execution occurred during preparation of these briefs.
