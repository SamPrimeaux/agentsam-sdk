# Lane F — assignment control

**Branch:** `samos/foundation-f-integration`  
**Source baseline:** `abc11f61a514571f639fe5884d408bcc1c1540c6`  
**Status:** APPROVED — integration in progress; acceptance gates not yet complete.

Read this complete brief and respond with the concise approval proposal; do not implement, mutate production, or publish until Sam explicitly approves your lane. The branch is already prepared; use it rather than branching again from main. Work in a separate worktree/checkout. Coordinate shared files through Agent F; never independently edit another lane's files.

**Founder clarification (2026-12-17):** ExecOS is an active service Worker and long-running VM-backed execution service. Its adapter label `execos-legacy` describes an existing implementation, not an obsolete product or permission to retire it. Preserve and repair its supported functionality alongside PTY_SERVICE, agentsamd, and provider-native runtimes. Do not delete bindings, rename persisted IDs, or replace transports merely because of the label. Remote Control is a plugin/connector, not the runtime owner. Verify actual capability support and preserve authority boundaries.

---

# Agent F — Integration and acceptance

## Supplied findings
- Baseline abc11f61a is clean/deployed; PR #1223 already reconciled pending runtime work, PRs 1217–1222 earlier merged. No package publication required; version reported by deployed health was 2.6.19. Existing publication freeze remains.
- A–E briefs include exact source findings. The previous suite passed 186 focused, 113 broader (one skipped), registry 60 Node and 5 Python; stale PID test remained failing. Do not represent this as complete filesystem conformance.
- Worker direct ExecOS connection proxy is `apps/local-studio/backend/worker/index.js:1933–1946`, configured bindings in `backend/wrangler.jsonc:119,129`, public-config.js:30–31. PTY_SERVICE direct usage not established in Studio source. `terminal-runtime-host.js` owns runtime client instantiation and selected connection dispatch, `terminal-sessions.js` owns session adapters, `acp-execution-host.js`, `iam-local-dispatch.js`, `iam-local-terminal.js` are existing host integration points. Preserve actual supported terminal/streaming routes. No arbitrary deletion of bindings or provider support; verify capability and transport independently.
- Source inventory generation already exists: `scripts/registry/generate-universal.mjs`, `generate.mjs`, `generate-docs.mjs`, `check-plain-command-errors.mjs`, `npm run verify:registry`. Use these, not a new registry. D's selected D1 metadata query found six short op mappings among nine active RC filesystem records. No production migration run yet.

## Proposed change set
F1. Review A's contract and B/D scope decisions before implementation. Assign exclusive owners as in briefs, require proposed shared-file edits by owner. Worktree each agent after approval, no stashes, do not touch unrelated historical worktrees. Integrate in dependency order A contract → B/C native → D authority + E consumer → final A/F bindings + deletion. Changes to shared test fixture only A; generated projections only F. Rebase/merge against current accepted integration baseline, no independent architecture rewrites.
F2. Own host wiring in `apps/local-studio/backend/worker/{index,terminal-runtime-host,terminal-sessions,acp-execution-host,iam-local-dispatch,iam-local-terminal,public-config}.js` and binding config only when required. Coordinate A adapter interface and D authorization. Preserve ExecOS connect behavior, test the existing service binding route with fake service and actual non-destructive supported endpoint when approved. Establish PTY_SERVICE capability/transport wiring using actual binding API and existing implementation, not assumed interchangeable with Go. If unsupported, explicitly report what remains and exact prerequisite; do not manufacture file support.
F3. Integrate existing tests and add enforcement against new parallel public file executors/operation IDs at actual dependency boundaries. Existing source generator checks, native suites, conformance fixture, policy tests, language and application consumer tests. Ensure no direct filesystem implementation reintroduced in public clients. Do not forbid legitimate internal file use (cache, build, storage, native adapters). Verify generated inventory matches actual source; handler readiness requires execution evidence not flags.
F4. Final disposition report: retained canonical IDs, superseded APIs/executors removed, temporary compatibility edges with reason/expiry, persisted scope mapping, per-runtime capability/authority tests, file changes, commits, clean status. Distinguish failed/skipped/unavailable tests. No deployment, package publish, migration execution or merging to main without explicit approval.

## Test gates
G0: A/B/D approved contract and per-agent ownership. G1: B Go and C Rust integrity; fixture-only tests. G2: D grants and E language/IDE consumer parity. G3: real canonical local/remote/native supported paths, explicit unsupported cases, no fallback. G4: old executor/capability removal after reference/compatibility checks. G5: `npm run verify:registry`, `node --test packages/runtime-protocol/tests/*.test.mjs`, affected Worker and SDK tests, native and Python tests per briefs, isolated package installation tests, `git diff --check` and clean final integration. No blanket release-train workflow. Use existing source build only after approved integration; verify exact SHA if later authorized to deploy.

Return proposed merge order, ownership resolution, concrete test commands and remaining decisions for approval. No discovery-only deliverable.

## Shared directive
- Before edits, respond with a short approval request: accept or correct the stated design, enumerate intended file changes, dependencies, test commands, and any genuinely unresolved decision. Do not repeat the supplied audit. Do not implement before Sam approves.
- Public SDK owner: `src/sam/client.js`; SamOS operation boundary: `src/sam/os.js`; runtime system authority: `packages/runtime-protocol`; portable contracts: `packages/agentsam-contracts`. Native engines implement computation. Remote Control is a plugin/tool projection, not runtime authority. ExecOS, PTY_SERVICE, agentsamd and provider-native implementations are eligible according to actual support and authenticated resource authority.
- Canonical filesystem operations are the 13 existing IDs in `packages/runtime-protocol/src/operations.js`: capabilities, list, search, stat, hash, preview, read, write, create, patch, rename, remove, mkdir (all `filesystem.` prefixed). Placement is context, not vocabulary. Distinguish permission grants from operations. A path base is never a trusted confinement grant.
- Do not create competing clients, registries, execution engines or redundant tables. Migrate, verify and remove superseded code; keep necessary compatibility only until consumers and persisted grants migrate. Preserve existing functionality, not all old code. No automatic permission widening, publication, deployment, version bumps, destructive cleanup or production mutations.
- A owns runtime-protocol/SamOS/contracts; B owns Go filesystem; C owns Rust Machine Core; D owns authority/catalog; E owns language and UI consumers; F owns integration and generated projections. Shared edits go through the owner. Worktrees branch from the approved SHA after approval. Use isolated temporary fixtures; never exercise destructive operations against real user files. Do not stop the running development daemon.
- Scope of audit: targeted source inspection and read-only D1 mapping query, not an exhaustive security audit or newly executed conformance suite. The preceding reconciliation suite passed 186 focused and 113 broader tests; one broader test skipped and the runtime-stop PID-file isolation test remained failing. Treat current behavior as source-backed, not end-to-end proven. Native scope, concurrent external writers and crash guarantees must be demonstrated rather than promised. No production mutation or new test execution occurred during preparation of these briefs.

---

## Founder-approved direction for proposal: native local container providers (2026-12-17)

**Status: proposal requested; implementation still requires explicit founder sign-off.** Extend the existing sandbox/container system rather than add a new public Apple-specific adapter, plugin, application, or package. This is a bounded follow-on to the current filesystem acceptance work. Do not derail G0–G5.

### Evidence and architecture

- Deployed source baseline abc11f61a. Sam iMac (ARM64, 16 GiB) has Apple Container 1.8.0 installed. Founder manually ran Alpine and Ubuntu 24.04 and created agentsam-dev from node:22-bookworm (2 vCPU, 4 GiB). This proves basic native VM-backed container execution, not hardened policy or integration. Existing container is not ours to modify.
- packages/runtime-protocol/src/adapters/provider-native.js:49–94 requires account_id, plugin_id, installation ID and a registered runtime tool mapping; client.js:253 only registers it if pluginToolExecutor exists. This is the specific constraint to generalize using the existing trusted host execution boundary, with installed-plugin and built-in host-native bindings as distinct authorization paths. Do not fabricate a plugin installation or accept caller-supplied provider/tool identities. Preserve existing plugin credentials, scopes and checks.
- Runtime Protocol owns the shared provider/adapter/substrate/transport/lifecycle vocabulary. Apple Container is an implementation choice under provider_native (provisioning); provider=local, host=owned selected Mac, substrate=container (VM-backed), lifecycle=ephemeral or persistent as explicitly selected. Use an existing trusted implementation selector/metadata field if available; propose a minimal validated field only if necessary. Distinguish the provisioner from the actual guest execution adapter. Do not make Apple a mandatory dependency.
- Reuse existing terminal_instances, terminal_connections, connection_credentials and terminal_jobs where applicable; no parallel container ledger without evidence of a genuine missing resource model. Never infer readiness from an installed CLI or a provider label. Existing Docker, Cloudflare, ExecOS, SSH, provider-native, and agentsamd paths remain supported; no automatic fallback between different placements or weaker isolation.
- Existing native Go Docker implementation: apps/agentsam-go-worker/runtime/internal/dockerapi/{client,http}.go, native discovery/tests in cmd/agentsamd/docker_capabilities_test.go. Existing consumers: packages/agentsam-desktop-shell/src-tauri/src/commands/docker_bridge.rs, src/commands/dockerize.js, src/lib/dockerize.js, apps/local-studio/frontend/src/lib/work/{docker-ide-workspace,remote-ide-workspace}.ts, apps/local-studio/frontend/src/components/runtime/DockerConnectionPanel.tsx. Inspect and reuse real lifecycle and operation paths, preserve provider-specific features without pretending identical CLI semantics. Relevant contracts: packages/runtime-protocol/src/{schema,operations,client,dispatch,selection,candidates}.js, adapters/provider-native.js, protocol/runtime/agentsam.runtime.v1.schema.json, apps/local-studio/backend/worker/{terminal-runtime-host,terminal-tool-authorization}.js.
- Apple reference: https://github.com/apple/container/blob/main/docs/command-reference.md and https://github.com/apple/container/blob/main/docs/resource-usage.md. Match commands/flags to installed 1.8.0 help, not assumptions from Docker or later upstream. Verified local help includes cpus, memory, labels, network, user, mounts and explicit SSH/nested-virtualization options.

### Proposed acceptance matrix

1. Discover multiple available compute backends from real executable/authorized evidence. An unavailable backend returns explicit unavailable, never silently selects host or a weaker sandbox. Local Apple is private account-owned compute, not shared hosted capacity.
2. One approved lifecycle contract supports provision/create, list/inspect/status, start/stop, execute, cleanup/delete as supported. Resolve canonical names in Agent A; use existing aliases only for compatibility. Image source is an approved OCI reference/digest, resource budgets are explicit, and observed actual state/revision is returned. Existing provider registrations remain compatible.
3. Defaults on this Mac: disposable environments, at most two concurrently, initial aggregate guest memory cap 6 GiB (proposed adjustable policy, not measured capacity), 1–2 GiB lightweight or 4 GiB build profile. Account/host-wide scheduling, disk/time/output limits, no credential inheritance, no automatic host home/socket/SSH mounts, no exposed ports or nested virtualization unless specifically approved. Deny unsupported network restrictions; no claim of isolation without measured tests. Do not use a home-sharing container-machine mode as the default sandbox.
4. Transfer approved source snapshots without untracked files or credentials, use isolated fixtures and return artifacts/diffs for review. Test binary/text filesystem parity using the existing conformance suite, valid exits and timeouts, cancellation, restart/dispose, account ownership and resource limits. Preserve existing host data and other users' containers. Never treat a Git worktree alone as security isolation.
5. Demonstrate actual native Apple lifecycle on a uniquely named disposable test environment (only after approval), verify no host mounts/credentials/ports and requested network boundary; verify resource-pressure and cleanup behavior. Demonstrate Docker and registered external provider regression coverage, with explicit distinction between real execution and mocked tests. Preserve ExecOS and PTY_SERVICE. Existing UI/CLI should expose supported provider choices, not a new standalone application.
6. Return compact approval proposal now: exact changed files, shared contract and trusted dispatch shape, native provider implementation scope, tests and explicit unsupported capabilities. Do not implement before founder approves. F coordinates dependency order and acceptance evidence; no package publish or deployment.

### Lane-specific responsibility

Coordinate a bounded follow-on G6 after filesystem acceptance, not a competing engine or expansion of current source work before approval. A owns contract and provider-native dispatch; B owns existing agentsamd native host backend; D owns authorization and mappings; E owns existing CLI/SDK/IDE projections; C is not assigned container provisioning. D/E must receive the accepted contract before implementation and must not infer that a native provider allows broader access. Verify Apple on actual Sam iMac, existing Docker and ExecOS compatibility, and mock/provider integration for unavailable cloud providers; distinguish real and fixture evidence. PTY_SERVICE correction: it is an HTTP VPC Service named iam-vpc configured for localhost:3099, not a raw socket; source only establishes an apparently unused health function, no proven execution path. Preserve the binding while investigating separately. Do not conflate private transport, isolation, and provider selection. No production deployments, blanket tool authorization, automatic service installs, package releases or unapproved environment creation. Record any unsupported guarantees as unavailable.

---

## Founder clarification — one compute ecosystem, no new Compute plugin (2026-12-17)

AgentSam Remote Control is the existing first-party optional plugin/MCP surface for connected machines, terminals, files, containers, sandboxes and private compute management. Do not create an AgentSam Compute plugin or Apple-specific plugin. Docker and Cloudflare remain existing provider integrations, not competing general-purpose compute products. The SDK/SamOS and Runtime Protocol own execution independent of RC installation; RC projects authorized operations into the plugin surface, never owns the underlying machinery or becomes a universal prerequisite. Use the existing native agentsamd host implementation for Apple Container and existing provider_native dispatch for actual plugin-backed provider operations. Reuse existing tool definitions/handlers and installation credentials; do not introduce fake plugin records, duplicate catalog entries, new registries, or recursive RC-to-RC dispatch. The earlier proposal to generalize provider_native is a design option to justify against actual bindings, not a mandatory rewrite. Keep provider identity, execution adapter, transport and provisioning distinct. Source evidence: src/mcp/server/rc/product.js:104–116 composes createRuntimeClient and host machine tools; src/mcp/server/rc/tools.js:134–149 already exposes list/pair with host/vm/container/sandbox substrate; apps/local-studio/backend/migrations/1370_docker_native_plugin.sql already defines Docker provider capabilities. Extend existing machinery and integration only after founder approves the concrete design. This clarification supersedes any conflicting suggestion of a separate Compute plugin.

Lane responsibility: Review all lanes for horizontal product spread, duplicate tools, recursive dispatch and provider-specific authorization. Preserve existing installations and runtime execution independent of RC. Coordinate the existing plugin/runtime catalog, not another product or registry.


## Execution checkpoint — 2026-12-18

Founder approved Lane F and required automatic discoverability, canonical invocation,
a first Cloudflare acceptance baseline of 374 permissions, optional OpenAI managed
agents/containers, ACP swarm execution, and deployment verification.

Evidence:
- Live D1 returned exactly 374 distinct OAuth permission scopes across eight plugins
  with permission definitions. The direct plugin-to-tool join returned six mapped
  operation IDs on the generic Cloudflare plugin and zero direct tool joins on the
  eight permission families/other OAuth plugin rows. This is not evidence that
  externally hosted MCP bundles lack tools; reconcile their discovered catalogs
  before claiming scope-to-operation coverage.
- Nine production Remote Control filesystem rows have canonical filesystem.* IDs.
  The D1-only migration and rollback now carry the engine tag.
- ACP run operations project configured ACP methods through the existing SAM
  registration boundary. Provider-managed agent definitions/sessions are separately
  bound through a selected adapter and an explicit host authorizer; they are not
  substitute ACP run records.
- OpenAI Agents API/container transport implemented and exported; fixture tests
  cover documented endpoints, version header, credential redaction, and error
  behavior. Existing Responses adapter already supports Code Interpreter and hosted shell.
- Focused SAM, ACP, OpenAI Responses/Agents regression suite: 45 tests passed.

Remaining acceptance: durable auto-discovery and full 374-scope coverage;
provider-native container lifecycle integration (do not insert OpenAI containers
into the local-machine-only index with exec=true); host/account binding and live
Agents API run; Geaux creation/identity mapping; agent session event reconciliation,
usage and webhook verification; native Python/container tools and consumer parity;
real parent/child swarm; IAM VPC PTY_SERVICE proof; desktop build, signing, deployment
and verification. A live provider or desktop acceptance result has not been claimed.
