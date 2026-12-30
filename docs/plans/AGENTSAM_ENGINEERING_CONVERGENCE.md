# AgentSam engineering convergence — product parity and system maturity

Status: **Proposed execution specification, not a shipped-feature declaration** · 2026-12-30
Baseline: `main@335af32eeafccae40e73869cfdd43310c5f016a6` · supplied CLI transcript v2.6.24 (older checkout).

## 1. Mandate

AgentSam should reach the reliability, usability, developer ergonomics and governance of mature engineering platforms, including Codex, while remaining a distinct product built on SamOS. Functional parity is an outcome benchmark, not a mandate to replicate another product's UI, protocol internals, implementation or feature naming. Our advantage is reusable deterministic machinery: addressable resources, composable operations, observable outcomes, explicit authority, verifiable state.

The aim is not more infrastructure. It is that a developer installs AgentSam, signs in once, selects a project and runtime, opens/resumes work, executes a real operation, reviews changes, validates, and releases from one coherent experience. On unsupported hosts a feature must say precisely why it is unavailable. Offline deterministic work must not require a cloud login. No customer's install may depend on the founder's computer, private infrastructure, personal credentials, paths, or repository.

This is a companion requirements specification to [the existing finish-line program](AGENTSAM_SDK_RELEASE_PROGRAM.md), **not** a second sprint ledger. Keep actual status in the existing program and existing AgentSam plan/GOAP/ticket machinery. Architecture stays in [SAM Kernel](../architecture/SAM_KERNEL.md), runtime authority in runtime-protocol, and delivery wording in [Delivery Closure](../standards/DELIVERY_CLOSURE.md). Evidence supersedes this plan wherever newer.

## 2. Evidence first — what is already ours

The supplied SDK README, CLI transcript and repository documents identify existing foundations, not universal runtime availability. The current main branch also contains PR #1543 (device list, revocation, per-computer access, QR/8-digit connection selection and live state). It is merged; installed/deployed acceptance is separate. Open PRs at baseline: #1542 (passkey/Touch ID recovery and DMG), #1545 (models/cost/payment/Apple readiness), #1537 (provider connection), #1536 (operational UX/execution cards), #1531 (APP inventory and OAuth route ownership). Inspect and finish overlapping work before creating implementation branches. Do not infer from titles that their implementation is accepted.

| Foundation | Existing entry / contract | Engineering use |
| --- | --- | --- |
| SAM kernel | AgentSamClient invoke/describe/discover, SamResult, operation registry | Shared operation semantics and receipts |
| Runtime protocol | agentsamd, native host, remote and sandbox adapters; runtime doctor | Placement, dispatch and lifecycle |
| Machine | Rust Machine Core/CLI, inspect/crawl/mine, managed runtime | Deterministic exploration, reuse and native evidence |
| CLI | command catalog, help, cheat-sheet, APIs, shell | Human and automation interfaces |
| Repository intelligence | Git context, AST/index/search, Merkle, recon | Bounded evidence rather than model guesses |
| Work | plan, GOAP, workflows, run, receipts, eval | Goals, orchestration, verification |
| Extensibility | agentsam-hooks, MCP, LSP, skills, plugin registry | Governed reusable tools and lifecycle events |
| Identity | identity package, whoami/login/logout, api-key, credentials audit | Delegated human/session and scoped service authority |
| Providers | models, providers, local inference, billing, explicit provider grants | Verified availability and cost accounting |
| Apps | manifest discovery and app inspect/doctor/validate/install/preview | Independent application identities and distribution |
| Desktop | Tauri shell, Swift native surfaces, native packaged helpers | Native UX and host integration |
| Hosted | Local Studio Worker, managed account state, remote control | Shared services and cross-device coordination |

The supplied CLI manifest list contains cad-creator, design-canvas, ecommerce-cms-agentsam, goalguru, local-studio, moviemode and samsketch. Discoverability is not proof of installability or supported native surface. The supplied README and CLI reference disagree about app install behavior; inspect actual handler and packed artifact before revising either. The supplied transcript also reports an unresolved app host, unverified bridge scope and dirty checkout; these are diagnostics to resolve, not reasons to create a parallel architecture.

Use [orientation skill](../../skills/agentsam-sdk-orientation/SKILL.md), [plan/GOAP skill](../../skills/agentsam-plan-and-goap/SKILL.md), [generated registry reference](../reference/AGENTSAM-REGISTRY.generated.md) and [CLI workflows](../reference/AGENTSAM-CLI-WORKFLOWS.md). Generate inventories from their sources rather than maintaining duplicate command counts.

## 3. Target operating model — three product surfaces, one machinery

| Surface | Owns | Must not own |
| --- | --- | --- |
| Cloudflare Worker / Local Studio web | Account/organization policy, issuer and grants, scoped credentials, authorized jobs, shared catalog, hosted pages, account events and durable remote coordination | Host OS process authority, a personal machine fallback, duplicate native algorithms |
| Installed AgentSam.app | Native workspace UI; projects, sessions, in-app terminal/diff, system credentials, local permissions and machine selection; invokes the same SDK contracts | Parallel account truth, a second operation registry, browser-only placeholders for native workflows |
| CLI / SDK / headless | Scriptable operation and automation entry, structured output, portable config, deterministic local workflows and independent package consumption | Implicit owner credential, UI-required job, hidden network dependency |

Execution is a separate axis: local native host; enrolled remote host; managed sandbox/container; hosted runner where explicitly supported. Runtime-protocol resolves a selected profile to an actual authorized executor. Choose transport dynamically from enrollment or service discovery; no new hardcoded host URL, port or credentials. A Cloudflare Worker coordinates or performs its own bounded operations; it is not a general-purpose POSIX terminal. No mandatory Docker/VM for native consumer use.

A single request follows: client or automation principal → authenticated actor/account → policy and resource grants → operation discovery → handler/runtime binding → approval if required → typed execution / streamed events → durable terminal state → receipt. UI views present this state, not independent implementations. Distinguish orchestration provider from execution host and model inference provider.

## 4. Functional convergence map

Every line has a domain owner and must acquire a path, actual handler, tests, and acceptance receipt during Wave 0. Initial states: **F** = named AgentSam foundation (not acceptance), **T** = target or unverified gap, **M** = merged code known but acceptance pending. Never mark a row shipped by documentation alone.

| Benchmark journey | AgentSam authority / starting point | Closure outcome |
| --- | --- | --- |
| Install and update desktop | APP contract, Tauri packaging / DMG, app doctor (F) | Clean machine install, launch, upgrade, uninstall; signed/notarized where required for intended distribution; rollback; no developer toolchain |
| CLI entry / SDK | command catalog, AgentSamClient, npm/Cargo/Python (F) | Every advertised command exercised from packed artifacts; deterministic offline operations; JSON/TTY parity and actionable errors |
| Human login/logout | identity, issuer, Keychain/vault (F) | PKCE/device flow where appropriate; secure session refresh, logout/revocation, account isolation across web, app, CLI |
| Passkeys, MFA and step-up | existing native/issuer paths; #1542 (T) | Native LocalAuthentication plus enrolled passkey/account recovery; email OTP where supported, no recurring onboarding |
| Device pairing/discovery | setup runtime, rc, remote, Connections; #1543 (M) | QR/code only selects an enrolled computer, not authorization; live status, scoped access, disconnect/revoke and reconnect across devices |
| Workspace lifecycle | existing accounts/policy/grants (F) | Join/move/leave, groups, roles, resource access and revocation; explicit entitlement versus permission |
| Human automation token | api-key/vault (F) | Scoped expiring credential bound to human/account with audit and immediate revoke; no confusing provider key with workspace token |
| Non-human service identity | service credentials and account types (F) | Independent principal, owner-scoped administration, direct grants, explicit connections, finite scoped tokens, distinct actor audit and lifecycle |
| Service-account sharing | account policy/grants (T) | Separate management permissions for configuration, token issuance, both; no creator privilege inheritance |
| SCIM / organization federation | identity adapters (T) | Later enterprise lane: provisioning/deprovisioning semantics, group sync and external lifecycle ownership; only advertise tested connectors |
| Admin API | existing account/credential endpoints (F) | Scoped administrative CRUD and audit; runner tokens cannot administer identities by default |
| Local runtime | runtime-protocol, agentsamd, machine (F) | Stable start, health, stop, reconnect, cancellation, bounded process/file access |
| Remote dev host | RC and runtime adapter (F) | Enrolled persistent host, authenticated secure transport, same runtime APIs, resume after disconnect; host-owned SSH optional |
| Sandbox/hosted compute | container profiles, compute, local Worker services (F) | Real placement, environment isolation, resource limits, network/secret policy; unsupported targets visibly disabled |
| Reusable environments | environment vocabulary, setup recipes, runtime profiles (F) | Versioned project config, shared defaults plus private overrides and setup/start actions, no secret committed |
| Integrated terminal / process | agentsamd/terminal capabilities, existing cards #1536 (F) | Per project/worktree PTY, resize, UTF-8, streaming, cancel, bounded scrollback, reconnect; copy output and rerun directly |
| Quick actions | workflow/command registry (F) | Project-scoped saved run/test/build/lint actions surfaced in app and callable from CLI; declared effects and real output |
| Worktrees and Git | Git capability handlers, context, delivery closure (F) | Create when explicitly needed, diff/stage/revert by hunk/file, commit/push/PR with permission; safe cleanup and dirty-tree protection |
| Code review | Git diff, Machine/recon, eval/receipts (F) | Review evidence with file/line anchors; review comments to actionable changes; no auto approval |
| Conversation/session lifecycle | local SQLite, hosted run/session contracts (F) | Start/list/resume/archive/delete, goals and metadata; cross-surface reattach, recovery after restart, clear retention behavior |
| Turn/item streaming | session/tool machinery and runtime-protocol (F) | Typed start/delta/end, tool and file approvals, revise/interrupt, replay cursors and explicit failures |
| Rich client/server integration | runtime-protocol and SDK, RPC/ACP interfaces (F) | Versioned request/response/events, negotiation, schema generation, bounded payloads, cancellation, auth and reconnect; protocol conformance |
| Hooks | agentsam.hook.v1, agentsam-hooks (F) | Trusted project/user/admin scopes, ordered defined events, bounded results, lifecycle receipts; fail closed for policy hooks, fail open for observational hooks |
| Plugin/MCP and elicitation | MCP connection registry, plugin tools, LSP (F) | Discovery/install/connect/authorize/healthy/bound states, live tool receipts, refresh/revoke, permission requests and no duplicated global tool records |
| Skills and project rules | skill catalog and AGENTSAM.md (F) | Discover, scoped precedence, validate and honor trusted skills, portability and registry drift gates |
| Multi-agent/tasks/goals | plans, GOAP, recon, eval, sub-agent ports (F) | Bounded delegation, parent/child cancellation, explicit budget, evidence and ownership; no unconstrained swarm |
| Repository knowledge/context | Machine, AST, index, Merkle, context (F) | Incremental fresh evidence, provenance, bounded retrieval, context/price awareness |
| Models and providers | provider catalog, adapters, model availability (#1545) (F) | Provider-authoritative IDs, availability, billing mode, context, cost/usage receipts; no static false support |
| Headless/scheduled jobs | workflow/run/receipts, service credentials (F) | Noninteractive auth, per-run isolated home, durable events/result, budget and timeout; owner-controlled schedules |
| Data durability / NFS | storage architecture, local SQLite, run receipts (F) | Explicit writer and database locality; local WAL only where supported; independent batch directories; shared SQLite only after lock validation and tested migration |
| Secrets and policy | identity/vault/account policy, runtime enforcement (F) | No plaintext in logs/config; narrow grants, least privilege, host enforcement, separate model/provider keys |
| Audit/analytics/admin | eval, receipt and account events (F) | Principal, target, result, policy version, usage, audit and retention; redact payloads and credentials |
| Native interoperability | Machine Rust, Go daemon, OCCT and native shell (F) | One semantic implementation, stable ABI/IPC boundaries and cross-language fixture conformance |
| Product documentation | existing generated inventory, contracts, APP manifests (F) | One source per fact; how-to, reference, architecture and troubleshooting all tied to real product path |

Benchmark inputs: supplied Codex service accounts/access tokens/authentication, user lifecycle, cloud and local environments, dev box/remote access, app-server, hooks, NFS, terminal and Git guides. Treat these as conceptual comparators, not AgentSam specifications. Research specific upstream APIs only if an actual integration is selected.

## 5. Wave program — one finished outcome before the next

These are acceptance gates, not dates or parallel feature branches. Reuse existing program ledger and active work. Initial reconciliation must classify each old claim as retain, revise, replace, or archive (with links), not blindly preserve or delete.

### Wave 0 — Documentation and system truth (first)

- Read the existing release program, architecture, ownership and package catalogs; inspect main/open PRs/worktrees/dirty changes. Finish valuable overlapping work; do not force reset or prune dirty/unmerged changes.
- On an authorized development host run the read-only baseline: `git status --short --branch`, `git worktree list --porcelain`, `agentsam cheat-sheet`, `agentsam capabilities --inventory --json`, `agentsam app list`, `agentsam app validate --all`, `agentsam runtime doctor --json`, `agentsam plan list`, `agentsam plan next --json`, `agentsam goap`. Inspect command help before flags; redact sensitive values before storing evidence. Do not run setup or re-index automatically.
- For each map row record source owner/module, registry ID if one exists, scope, surfaces/runtimes supported, package, migration/state owner, implementation and deployment evidence, test/perf fixtures, documentation links and one next unresolved gate. Reuse existing registry and plan references; no new database or tracker.
- Organize docs by user outcomes: Getting started (install/login/project/first run), Work (projects/terminal/Git/review/goals), Environments (local/remote/sandbox), Automation (tokens/runner/hooks), Administration (roles/policy/devices), Architecture & reference (runtime, SAM, schemas, SDK, ABI), Troubleshooting and Release receipts. First reconcile existing pages and update entrypoint/navigation; create a new doc only where no canonical home exists. Generate reference from real catalogs; keep target design clearly labeled.
- Acceptance: all matrix rows have owner/source or explicit unknown, conflict log resolves contradictory docs, existing commands and app manifests are mapped, current baseline and blockers linked, registry verification succeeds (`npm run docs:registry`/ `npm run verify:registry` as appropriate). No customer-facing claims upgraded without evidence.

### Wave 1 — Make installed desktop boringly dependable (P0)

Start with #1542, #1543, #1537 and existing auth/runtime paths, then align web and CLI. Verify installed DMG launch, account sign-in/refresh, device list and pairing, local target resolution, missing/offline/revoked target, recoverable auth errors and meaningful persistent trusted sessions. Consolidate duplicate agents/services via ownership and migration only after inspection. Eliminate localhost guesses, stale connection IDs and legacy terminal fallbacks; retain compatibility through explicit adapters if still used. Native Keychain and device-local private keys, system authentication, scoped approval persistence, no blanket security bypass. Do not replace working refresh systems or rotate roots. No mandatory Docker. 
Gate: clean user/machine scenario; fresh install → sign-in → pair → execute read-only then authorized write → disconnect/reconnect → resume → revoke → blocked; app restart and sleep/wake verified. Packaged, not merely browser, acceptance.

### Wave 2 — One workstation, complete developer loop (P0)

Use #1536 and existing Workbench, terminal, Git, runtime and plan packages. Build a coherent AgentSam-native project/session navigator, compact command palette, terminal output/run cards, reusable actions and diff review with inline comments. UI must expose true task state, cwd, chosen runtime, authority and recovery without raw JSON noise; CLI/API expose the same data. Keep design distinct and accessible. Add scoped setup scripts and per-OS overrides by extending the existing project vocabulary. Never run setup on unrelated projects automatically. Do not create new worktrees merely to navigate.
Gate: open existing repo → inspect → run test → show failure and fix → inspect diff → stage intended chunk → verify test → resume session → authorized commit. Keyboard navigation, accessibility labels, terminal resize/interrupt/reconnect, Unicode and failure path validated on installed app plus CLI.

### Wave 3 — Runtime and protocol convergence (P0)

Inventory protocol messages and public API before any new endpoint. Reuse runtime-protocol dispatch/lifecycle and SAM operation semantics; decide whether missing richness is an extension at existing RPC/ACP boundary, not an app-server clone. Specify stable thread/session/turn/item identities, event ordering/cursors, version negotiation, idempotency, error schema, cancellation, replay and event backpressure. Standardize platform and executor capability probes and account/resource checks. Use in-process FFI only for computational libraries; authenticated IPC/service transport for privileged or remote work. Enforce deadlines/output budgets and terminal resource cleanup.
Gate: shared fixtures exercise actual CLI/desktop/hosted adapters, event replay after disconnect has no missing/duplicate semantic transitions, unauthorized target denied, unsupported version diagnosed. Deterministic operations work without model or hosted credentials when local scope allows.

### Wave 4 — Headless identity and trustworthy automation (P1)

Extend existing accounts, service credential and vault authority before creating new tables. Require human, non-human service principal, device, session, provider connection and provider billing project as separate identities. Personal token acts for its subject; service credential acts for a separately owned principal, not creator; provider keys never mint workspace rights. Admins delegate configuration and token management separately, with audited creation, finite expiry, overlap rotation, revoke/disable, and no implicit plugin inheritance. Group/role/feature entitlement and resource grants evaluated at execution; deny cross-account. Credential material shown once or securely delivered; store encrypted/hashed as appropriate; never put token in source/argv/logs. Prefer unattended worker secret injection, not saved developer login. 
Headless contract: select explicit runtime/project → credential check → structured operation/job events → bounded exit/result → receipt. Discover existing headless flags before naming new ones. Provider-platform service accounts, third-party workspace service accounts and AgentSam service identity remain separate even when an adapter connects them. SCIM and enterprise Admin API extensions follow native lifecycle proof, not prerequisites to personal installation.
Gate: run on clean trusted runner with non-human identity and no personal/browser login; expiry/rotation/revocation, least privilege, disabled principal denial, plugin scope and attribution verified. Native verification remains owner-controlled; GitHub Actions stays disabled unless owner changes policy.

### Wave 5 — Runtime environments and durable scale (P1)

Separate project definition (portable config, repo ref, setup/start, actions, required capabilities), runtime placement (host/profile/sandbox), instance/job state, account connections and private secrets. Publish reusable environments only if supported; version inputs, lock dependencies, cache immutably by content/toolchain/platform, verify stale cache and isolated job behavior. Native Mac is optional placement; remote Linux or container only when needed. Do not provision new paid compute by default.
Use existing storage architecture. Local SQLite stays per owner/project/job with one writer strategy; do not share WAL over NFS across hosts. For shared durable rollouts use local per-job databases and immutable event/artifact storage; interactive shared DB only if file locking is proven and planned migration/backup/recovery tested with all writers stopped. Do not import Codex database paths or migration commands into AgentSam. Back up before migration, explicit schema version, transaction/retry policies, durable job lease and exactly-once effect via idempotency; avoid claiming exactly-once transport. Bound queue, concurrency, retries, output and worker cleanup, reconcile lost leases and network partition.
Gate: same small workload on local and remote/sandbox where supported; isolated parallel jobs, cancel/restart, lease expiry, lost connection, restore and migration tests; track throughput, latency, disk/memory and cost.

### Wave 6 — Extensibility, intelligence and governance (P1)

Reconcile hook event coverage and trust with actual `agentsam.hook.v1`. Lifecycle pre/post model/tool, approval, session/turn, compaction, subagent and stop semantics only where implemented; managed/project/user precedence and finite timeouts; explicit observation vs blocking policy, background hook cancellation/receipts. Canonical registry resolves MCP/LSP/plugin handlers and permissions, not duplicate tools across surfaces. One agent loop and bounded subagents via existing machinery. Use Machine/AST/Merkle evidence and retrieval not repeated model calls. Config import must be opt-in and never carry arbitrary hooks or secrets blindly.
Gate: one complete extension journey with real authorized tool and hook, refusal and timeout, revoke/reconnect, version compatibility, bounded delegation/cost and account-scoped evidence. Preserve plugin UI unless a genuine broken journey requires repair.

### Wave 7 — Native hardening, performance and distribution graduation (P0 cross-cutting, final closure)

Apply performance measurement at every wave; consolidate last-mile release here. Respect SAM Kernel responsibility boundaries: Rust Machine for deterministic resource perception/integrity, Go agentsamd for process/PTY and service lifecycle, Swift for macOS integration, C ABI for versioned binary boundary, C++ OCCT for computational geometry, TypeScript/Node for orchestration and adapters, Python for independent SDK/scientific consumers. No language-wide rewrite or gratuitous C ABI layer. Inventory actual ABI symbols, handle ownership, alloc/free, encoding/errors, thread safety/cancellation, panic/exception boundaries, versioning; test first bounded Machine inspection fixture across supported languages. Use IPC auth across privilege/process boundaries; no secrets in shared memory/argv. Preserve native runtime compatibility and independently extractable packages.

Capture clean-start/cold and warm startup, idle RSS/CPU, first-event/PTY latency, indexing time, memory slope across long sessions, retry overhead, binary/DMG size, artifact install and p95 under concurrent workload. Set numeric budgets from measured baseline and target hardware; regressions require reason and approval, not invented current numbers. Profile actual installed macOS bundle (Instruments when available) and host workers. Optimize measured hotspots; do not prematurely strip required runtime assets. 
Gate: dependency and license scan, deterministic release verification, clean external npm and native install, version-aligned artifacts, rollback/restore, accessibility and recovery, signed/notarized macOS distribution when applicable. Publish/deploy only from clean synchronized main with owner-authorized version and credentials. Keep Apple signing, paid compute, registry publication and deployment as explicit owner decisions.

## 6. Acceptance harness and scale rules

Each row progresses independently: declared → handler bound → authorized → executed → verified → merged → deployed/installed → accepted. State names are evidence labels, not interchangeable. Dashboard/docs may derive readiness from canonical sources. A disabled/missing provider must render truthful status and remediation, not global fallback.

Test pyramid: schema/contract and ABI fixtures; unit tests; adapter parity; integration on real authorized hosts; clean-room artifacts; full desktop/web/CLI journeys; fault injection/recovery; security and performance regression. Reference the exact source SHA, package version, runtime profile, selected host category, actor category, route/operation, fixture, assertions, timings and sanitized receipt. Test failures are attached; real auth tokens, personal paths and sensitive account data are not.

Optimize for one source of truth per operation, one permission decision per relevant action, bounded queues and events, progressively hydrated context, real caching and incremental indexing, portable paths/config, no per-customer source fork. Treat latency, retry, memory, logs, retrieval and provider-reported costs as first-class telemetry; reconcile provider usage and estimated costs explicitly rather than fabricating exact billing.

A surface is complete when a customer can discover, use, understand failure, recover, and verify the result without the developer's assistance. Native desktop may not lag the supported web journey; differences caused by operating system or entitlement must be documented. No fixture-only flows or fake healthy indicators.

## 7. Coordination and closure

No parallel replacement projects. Up to two independent editing lanes plus one read-only verification lane only when the owner authorizes coordination; otherwise sequential. First check existing branches/PRs and dirty worktrees. Reuse overlapping branches; make one focused branch only when genuinely new scope requires it. Preserve and disposition unmerged work; no force prune/reset; do not reactivate CI to circumvent verification.
One wave ends with explicit accepted evidence or a precise blocker. Update the existing release-program ledger and plan/GOAP records, then move to the next unaccepted gate. No version bumps, production mutation, package publish, Apple enrollment, provider grant expansion or root-key rotation implied by this documentation.

First implementation assignment: complete Wave 0 source mapping and documentation reconciliation, then select the first unmet Wave 1 installed-product acceptance gate. Continue #1542/#1543 acceptance before inventing another login/pairing system. The baseline is a repository snapshot and supplied transcript, not a comprehensive code/host audit; all implementation and performance claims still require verification.
