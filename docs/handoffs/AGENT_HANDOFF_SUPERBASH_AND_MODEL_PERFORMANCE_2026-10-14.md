# AgentSam handoff: Superbash — native execution, polyglot composition and measured model performance

Revision: 2026-12-31 · **Engineering direction / proposed consolidation**, not a claim of shipped functionality. Replaces the October execution plan; the canonical SAM, runtime and authority contracts remain unchanged. [Historical October handoff](https://github.com/SamPrimeaux/agentsam-sdk/blob/af57c1ce0320656529584d6a79d195c2fb7dbf8f/docs/handoffs/AGENT_HANDOFF_SUPERBASH_AND_MODEL_PERFORMANCE_2026-10-14.md).

## 1. Mission

AgentSam must use the computational machinery already on the user's machine. A model should not require five separate inferences and remote tool requests to gather facts that one authorized local script can compute quickly. Use deterministic software to inspect, compute, transform and verify; use models to interpret intent, plan, author changes and explain evidence. Optimize cost per verified successful task, not just model capability, token count or tool-call count.

**sam.superbash is the existing SAM shell-composition operation.** Bash is an existing shell and scripting language, executed by an interpreter process. It coordinates programs, pipelines, conditions, loops and I/O. Superbash is not a new programming language, daemon, OS, terminal, container, provider, sandbox or workflow engine.

- One operation identity, one portable contract, one trusted dispatch path for the selected lane. No additional shell daemon, provider catalog, credential registry, database or Worker binding.
- SAM owns operational semantics; @inneranimalmedia/agentsam-contracts owns operation/tool/receipt types and schemas; @inneranimalmedia/runtime-protocol owns runtime selection, adapter dispatch and lifecycle. Extend those authorities, not parallel vocabulary.
- accounts.id is canonical ownership. Validate membership, actor/session/service identity and grants with existing Identity and Grants. Project and installation identify scope, not account ownership. Never infer authority from script input or device ID.
- agentsamd is the preferred native host for AgentSam.app and RC when supported; it enforces the machine boundary and OS permissions. Neither Bash nor a language binding owns account authorization.
- CLI, AgentSam.app (including the Local Studio surface), web, MCP and language SDKs consume the same semantics. Explicit availability differences are attributable to host, platform, permission or resources.
- No hardcoded operator paths, credentials, domains, IDs or magic environment settings. Existing account/installation configuration and injected resources decide availability. No silent cross-lane or provider fallback.
- Work only within current user authorization. Do not make shell execution a way around a denied structured tool, network policy or approval.

## 2. Current evidence, not October assumptions

| Observation | Source and implication |
| --- | --- |
| Script operation is on main | src/sam/operation-packs/generated-v2/scripts.js delegates save/get and execution to injected scriptStore and processRuntime.executeScript. Preserve operation IDs and injection seam. |
| CLI currently uses a Node-based local adapter | src/sam/shell-host.js constructs createLocalScriptRuntime; src/sam/adapters/local-script-runtime.js uses bounded runProcess, profile-free Bash, restricted environment, cwd checks and receipts. Do not mistake this for agentsamd dispatch. |
| Script storage exists | src/sam/adapters/local-script-store.js implements immutable versions, content hashes, optimistic revision checks and account/actor/installation scoping. No second registry. |
| Local Studio has a server execution route | apps/local-studio/backend/server/routes/api/local-exec/run.post.ts uses the Node adapter. Inspect actual conversation binding and authority propagation: the inspected POST route bearer-checks, passes body-supplied identity fields, and instantiates runtime at server process.cwd(). Prove server-derived authority, per-request authorized project root and action policy before advertising parity. This is an audit finding, not proof of exploitability. |
| Native execution contracts exist | apps/agentsam-go-worker/runtime/cmd/agentsamd/main.go declares agentsam.runtime.v1; packages/runtime-protocol/src/operations.js lists terminal.execute plus filesystem, Git and process operations. Reuse existing registered execution/lifecycle APIs. |
| Python interoperability has a foothold | python/README.md and python/docs/gaps.md describe ProcedureClient delegating to a trusted host and an experimental PrimeTech inventory procedure via sam.superbash. This is not a general Python Superbash binding yet. |
| October's missing-discovery claim is stale | src/agent/capability-adapter.js exposes capability.search, describe, status, invoke and tools.search alias; src/agent/responses-runner.js bootstraps discovery. Measure actual binding/visibility, not create another search engine. |
| Live RC execution, Dec 31 | Two ChatGPT-to-iMac terminal probes succeeded with exit 0 and no approval prompt in that session: 49 ms daemon-reported execution / 3.857 s tool round trip; 12 ms / 4.035 s on default machine selection. Retained output retrieval 6.944 s. Jobs tjob_950291079f5e423bad7d and tjob_b430097db79a47c9a018. This proves RC terminal execution, NOT the Superbash native binding or all policy paths. The non-command delay is not attributed to a specific service yet. |

The October 29/29 test result is historical. The October branch/reset instruction is obsolete; do not reset a current worktree. Check current evidence and plan state first.

## 3. Execution architecture

~~~text
AgentSam CLI / app / web / MCP / Python / Rust / Swift / Go / JS / TS
                 | same authorized SAM operation
         sam.superbash / sam.script.save / sam.script.get
                 | existing runtime protocol + authority
          selected local / remote / sandbox adapter
                 | agentsamd or explicitly configured conforming host
                 +-- Bash interpreter
                       +-- Git, rg, tree, jq, ls, find
                       +-- python3, node, installed TS runner
                       +-- native Rust, Swift, Go, C/C++ executables
                 | bounded stdout/stderr + exit status + receipt
                 v
          original SDK / model / user
~~~

The OS schedules processes and performs I/O. Native engines retain their computational responsibility. The runtime launches and tracks jobs, applies machine controls and handles cancellation. SAM operation semantics govern authorized script/artifact inputs and receipts. Bash is the composition surface, not the owner of every layer.

Keep direct executable/argument-array operations (terminal.exec and the existing runtime terminal.execute contract) for individual commands or when arguments are data. Use Superbash for meaningful multi-command composition. Never turn every operation into a shell string or replace typed filesystem, Git, vault, DB, deploy, provider, CAD or media APIs with Bash. Prefer a specialized deterministic SAM operation when it already answers the question.

## 4. Every language can call it; it can coordinate every language

These are separate requirements:

1. **Caller interoperability:** Swift, Rust, Go, Python and JS/TS clients can submit the same operation through their existing SDK bindings or authenticated runtime/service protocols. Do not make Swift or Python launch Node or an extra CLI merely because the current adapter is JS. Browser clients use the authorized host; a browser does not spawn a local shell.
2. **Child interoperability:** On the selected runtime, Bash can invoke installed and permitted interpreters and executables, e.g. python3, node, an explicitly installed TS runner, cargo/compiled Rust, go, swift/compiled Swift, clang/compiled C/C++, Git and system utilities. Missing tooling is an actionable unavailable result, not permission to silently install, switch host, or claim language support.

| Caller | Binding direction (acceptance target, not shipped claim) |
| --- | --- |
| JS/TS | Existing SAM client.invoke + trusted host binding. Preserve browser/Worker-safe and node-only module boundaries. |
| Python | Extend AgentSamClient trusted-operation delegation already used by ProcedureClient; no second Python shell executor or required Node subprocess. |
| Rust | Existing native SDK and authenticated protocol clients. Security/integrity/compute remain native responsibilities; no new Rust terminal daemon. |
| Swift | Existing desktop/native bridge and authorized operation client; native UI for progress/approvals, not independent authority. |
| Go | Existing agentsamd/runtime protocol and process subsystem; do not recreate SAM inside the daemon. |
| CLI/shell | Existing registered CLI/client invocation, with stdin/file input where supported; inspect command catalog before adding syntax. |

Generate or reuse shared contract bindings. Use C ABI where appropriate for existing embedded computational libraries, authenticated IPC where crossing processes. Do not add an ABI, gRPC service, daemon, npm workspace or alternate schema simply because a caller uses a different language. Reuse already supported stdio, local sockets, HTTP(S) and native RPC transports with authentication.

### Example: one bounded repository reconnaissance script

This is one Superbash script body, not a newly shipped CLI command. Run only in the authorized project root on a runtime with the required tools. Exclusions are for relevance, not sandboxing.

~~~bash
set -e -o pipefail
export GIT_OPTIONAL_LOCKS=0
printf '=== repository ===\n'
git rev-parse --show-toplevel
git status --short
git diff --stat
printf '\n=== structure ===\n'
if command -v tree >/dev/null 2>&1; then
  tree -L 2 -I 'node_modules|target|dist|.git|.agentsam' .
else
  ls -la .
fi
printf '\n=== package ===\n'
if [ -f package.json ] && command -v jq >/dev/null 2>&1; then
  jq '{name,version,packageManager,engines}' package.json
fi
printf '\n=== installed tools ===\n'
for tool in bash git rg jq tree python3 node cargo rustc go swift clang; do
  if command -v "$tool" >/dev/null 2>&1; then
    printf '%s: available\n' "$tool"
  else
    printf '%s: unavailable\n' "$tool"
  fi
done
~~~

For large trees prefer existing bounded repository indexes, git ls-files -z or rg --files with explicit output limits rather than dumping the repository. PATH availability is not toolchain conformance; probe actual versions and ability to perform the required work. Use NUL delimiters or typed APIs for filenames; treat external data as arguments/stdin, never interpolated executable shell text.

### Example: Bash coordinating Python

~~~bash
python3 - <<'PY'
import json, pathlib
p = pathlib.Path('package.json')
if p.is_file():
    d = json.loads(p.read_text())
    print(json.dumps({'name': d.get('name'), 'version': d.get('version')}))
else:
    print(json.dumps({'package_json': 'not_present'}))
PY
~~~

Prefer jq alone for trivial JSON, Python for richer analysis, native Rust/C/C++/Go for appropriate heavy compute, Swift for Apple-native functionality and JS/TS for app/SDK logic. Compile expensive native artifacts once where possible. Prefer existing PrimeTech procedures and pinned script artifacts for repeated work. The shell is glue, not a replacement for domain engines.

### Existing operation boundary

~~~json
{"script":"printf '%s\\n' ready","relativeCwd":"."}
~~~

Send input to sam.superbash through an authorized caller binding. For repeat execution use the existing scriptArtifactRef returned by sam.script.save instead of inline script (exactly one). Preserve expectedVersion and hash semantics. Verify live schema before adding fields; proposed argument/data binding, streaming or long-job extensions must be additive or explicitly versioned and conformance-tested. Do not accept model-supplied actor/account/installation or permission decisions as authority.

## 5. High-leverage dispatch policy

| Work | Preferred approach |
| --- | --- |
| Repository orientation, branch/diff/status, toolchain checks | Existing bounded repository operation or one compatible reconnaissance script; reuse indexes when authoritative. |
| Search, JSON/CSV/logs, hashes | Scoped workspace operation or rg/jq/awk/sort/Python/native helpers; filter locally to compact evidence. |
| Build/test/lint/typecheck | Existing project commands and exact cwd/argv, batching dependent steps when effects share authorization; report step-level outcomes. |
| Independent reads | Batch compatible work and use bounded parallel execution only when machine scheduling policy permits. |
| CAD/BIM/media and heavy compute | Existing native domain engines and pinned procedures; coordinate inputs/outputs without recreating engines. |
| File changes | Prefer scoped hash-checked workspace edits and Git verification; scripts with writes require matching grant. |
| Deploy, billing, vault, DB writes, publish, destructive actions | Existing typed authorities and specific consent; no blanket batch combining unrelated privileged actions. |
| Untrusted code | Explicit isolated sandbox with actual filesystem, network and resource controls. No downgrade to trusted user-space Bash. |

Batch when actions share target, scope and authorization and no intermediate user/model decision is required. Separate unrelated effects, irreversible actions and steps requiring fresh authorization. Never automatically execute tool output as code.

## 6. Lifecycle, authority and security

- Preserve existing script save/get/execute IDs and stable contract. One request, one canonical execution lifecycle/receipt; correlate runtime job, execution step and tool call using existing identifiers. Avoid duplicate accounting.
- Resolve account, principal, membership/grant, project/installation root and selected lane/connection from trusted host context. Requested targets are intent until verified. Validate cwd including symlinks. **cwd is not filesystem isolation.**
- Preserve exact script or immutable artifact hash, effective cwd, lane/connection and applicable inputs/effects in scope approval. Reuse still-valid matching scoped authorizations under configured ask/auto/custom policy; respect expiry and revocation. Never infer permission from installed tools. No blanket bypass.
- Existing arbitrary Bash is privileged. Use typed read-only operations for simple inspection where policy authorizes without a prompt. Neither command names nor regex inspection prove that arbitrary shell code is read-only; substitutions, redirections, hooks and child processes can change effects.
- Restrict subprocess environment with the existing security boundary. No raw API keys/OAuth tokens in scripts, model context or logs. Use authorized vault/provider mechanisms for required credentials. Scope, redact and bound outputs. Shell processes still have the OS user's accessible resources unless isolated.
- Preserve profile-free Bash (--noprofile --norc -e -o pipefail in current adapter). Bash -e has exceptions: handle expected nonzero statuses explicitly, e.g. rg no match. Probe Bash version, including older macOS system Bash; document supported baseline. Avoid eval and shell interpolation of untrusted data. Use set -u only when the script contract handles unset variables.
- Respect shared execution timeout policies, cancellation/process-group cleanup and output caps. Current Node source defaults to two concurrent runs per host process, 200 KB script cap and 256 KiB output (max 1 MiB). Read current shared timeout constants, not stale October limits. Per-process concurrency is not a machine-global queue.
- Converge with existing native job scheduling, account limits and spend controls. No new scheduler. Long work uses existing jobs/PTY/progress/checkpoints and durable receipts. Do not shorten all workloads for a latency target. On disconnect reconcile original job before retrying; idempotencyKey in current script adapter is correlation only, not exactly-once execution.
- Existing macOS caffeinate wrapper is optional and explicit; probe availability, preserve approval and timeout. It is not a cross-platform executor.
- Keep local, remote and sandbox explicit. Node Superbash currently binds local only; expand using verified authorized runtime adapters, not inferred transport. A local machine reached by HTTPS is still local placement; a VM is not automatically a sandbox. No cross-lane fallback.
- Keep the existing immutable script store and project-owned SQLite/receipt paths or existing hosted ledger. No new DB tables without demonstrated schema gap and approval. Verify artifact scope and hash on retrieval and execution.

## 7. Performance engineering: reduce trips, not correctness

The same machine's RC command completed in 12 ms while the observed tool round trip was 4,035 ms. Roughly 4,023 ms was outside reported command execution; instrument the critical path before blaming a component. Five independent 4-second requests may become one batch, but savings depend on actual workload, transport, policy and concurrency. Do not extrapolate a single probe into an SLA.

Trace the existing execution/telemetry/receipt path using correlated IDs and monotonic per-process timings. Measure critical path rather than adding overlapping spans:

1. MCP/SDK receive and response serialization; external-client round trip separately.
2. Identity, grant/policy, registry/schema validation and selected connection resolution.
3. Admission/queue wait, transport setup/reuse, daemon receive, time to first output.
4. Daemon process preparation, Bash startup, child process duration and output handling.
5. Completion/cancellation/reconciliation, receipt and output persistence, response delivery.

Optimize duplicate lookups and verified round trips first. Reuse valid sessions/connection metadata with explicit TTL/invalidation/revocation; reuse authenticated persistent connections where supported; parallelize independent reads; batch deterministic steps, filter outputs, hydrate only relevant tools. Move only truly noncritical analytics off the response path, not durable mutation evidence. Profile process overhead only when measured. Do not cache permissions outside validity or scope.

| Proposed initial target (not measured) | Gate |
| --- | --- |
| Warm local trivial probe | p95 <=100 ms for native dispatch + trivial child, measured separately from app startup. |
| Platform warm request | p95 <=500 ms excluding external MCP-client overhead and material command workload, on verified local connection. |
| End-to-end warm MCP probe | Aim for p95 <=1 s on same test network. Attribute external overhead; revise based on evidence, not guarantee. |
| Batching | Compare 5 and 10 independent same-scope reads in separate calls vs one authorized script: aim for >=50% lower transport/dispatch overhead when round trips dominate. |
| Safety/quality | No increase in unauthorized actions, regressions, incorrect results, lost receipts or hidden failures. |

Collect cold and warm trials (target >=30 comparable samples per case), p50/p95, queue contention, retries, output bytes, model requests, provider-reported usage/cost (separate estimates), and cost per verified success. Progress after ~2 s of silence is UX feedback, not a timeout. Compare identical scope and work on same host before/after. No reduction in security or correctness to meet timing.

## 8. Conformance and acceptance

Extend existing operation schemas and runtime conformance fixtures; generated inventories must track actual handlers and published packages. Preserve normalized result semantics: authorized lane/connection, execution/job identifiers, script hash, status, exit code/signal, bounded stdout/stderr, duration, error code/remedy, output availability and receipt. Add fields only through existing shared contracts; never expose credentials.

| Test | Required evidence |
| --- | --- |
| Cross-language callers | JS/TS, Python, Rust, Swift and Go submit the same small fixture through actual packaged/authorized clients; equivalent normalized receipts. Unsupported bindings report unavailable. |
| Polyglot children | One Superbash fixture coordinates system commands and installed Python/Node/TS/Rust/Go/Swift/native tools; record selected target, toolchain versions and results. Missing interpreter/tool yields specific unavailability. |
| Host parity | CLI, AgentSam.app conversation, authorized web/RC/MCP call use same operation/authority with same fixture. Local is priority; verify remote and sandbox separately only when bound. |
| Adversarial authority | Wrong account/actor/project/connection, forged body identity, revoked/expired grant, changed script/cwd or lane, symlink escape, denied write/network, no token leak. Prove trusted host enforcement; do not assume approved shell is isolated. |
| Lifecycle and output | Exit 0, nonzero, stderr, expected nonzero substep, cancellation, process tree cleanup, timeout, output limit, queue saturation, disconnect/reconcile, concurrent save, stale artifact, retained output. |
| Clean-room installation | Pack and install release candidate outside monorepo with clean HOME, nested repo, discovered root, doctor, save/get/execute and receipts; no operator-specific path/domain or required paid cloud service for configured local execution. Use real authorized identity setup, not a bypass. |
| Model quality | Fixed task fixture scores, tool visibility, permission paths, correct outcomes, rounds, cost and latency. Verify provider tool/result translation, actual effort/caching/streaming support. |
| Performance | Reproduce current RC baseline, compare typed argv vs equivalent script vs multiple tool trips, trace gaps and assert output/result parity. |

Run existing integration tests and diagnostics first; verify actual installed CLI flags and paths before recording proof:

~~~bash
node --test test/integration/sam-superbash-local.integration.test.mjs
node --test test/integration/sam-shell-runtime.test.mjs
node --test src/sam/operation-packs/generated-v2/test/*.test.mjs
agentsam sam describe sam.superbash
agentsam sam doctor
agentsam doctor --json
~~~

Do not substitute mocked clients or test-only identities for live user acceptance. Reuse existing release and CI gates.

## 9. Model capability and experience (retained from October, revised)

- Keep canonical discovery/bootstrap (capability.search/describe/status/invoke and tools.search alias). Make Superbash actually discoverable and bound according to host and grants, not an unconditional prompt injection. Hydrate appropriate schemas on demand. Measure rather than indiscriminately raising tool limits.
- Version a short provider-aware playbook: inspect deterministic evidence, choose specialized safe tools, group related shell steps when appropriate, verify outcomes, recover from structured errors. A denied action is not a cue to use Bash to bypass policy. Only use sanctioned alternatives that independently satisfy the same authority.
- Retain the fixed 10–15 task eval suite: agent-invoked doctor/status, repository reconnaissance, JSON/Python transformation, pinned script run, failing test repair, safe patch, multi-file change, tool failure, cancellation. Use existing src/eval, telemetry and receipts. Compare provider/model success, offered/called tools, rounds, no-progress stops, cost and time; preserve provider-reported usage and actual model routing.
- Doctor and compact boot/status should report actual SDK/executable path, project root, active model, toolchain/Bash, selected runtime and lane, capability ready/unavailable/needs-approval reason, exact remedy and verified health. Distinguish declared/installed/verified. Correct stale version skew against actual package/lockfiles and shipped artifact.
- October's agent inability to run agentsam doctor is a regression case. Make suitable read-only product diagnostics typed and agent-callable when granted; no arbitrary CLI allowlist bypass. Denials return machine code, explanation, recovery and sanctioned alternatives where available.
- User-facing runs show action/target approval, progress, streamed or bounded output, matching cancel/resume, final status/receipt, actual model and money spent. Avoid repeated approvals for valid matching grants; preserve denials. Remove noisy nonactionable startup warnings without suppressing real failures.
- Scout/Planner/Builder/Verifier/Reviewer roles reuse existing GOAP/agent/skill primitives only when complexity and user policy warrant. Trivial deterministic calls don't need a team. Shares scoped context/budget, passes compact typed evidence, and verifies Builder output with real tests. No unprovoked autonomy or self-modification.

## 10. Implementation sequence and definition of done

Use the existing GOAP/project ledger for authorized work; this doc is a revised engineering handoff, not another tracker. Inspect branch state and preserve existing changes. Prioritize AgentSam.app, CLI and web parity before unrelated expansion.

1. **Baseline and reconcile.** Verify existing SAM/terminal ops, host binding, toolchains, receipts and actual installed builds; record timings. Audit Local Studio route authority/cwd and canonical account resolution (shell-host.js still has owner_account_id compatibility fallback). Verify canonical owner before changing storage/identity.
2. **One native seam.** Bind injected processRuntime.executeScript to existing runtime-protocol/agentsamd execution for supported hosts. Preserve compatible authorized local Node adapter where an explicitly selected portable installation uses it until native conformance is proven. Never silently fall back from authorized native route. Keep generated script handlers and store. Remove overlapping dispatch only after parity.
3. **Polyglot clients.** Extend existing clients with shared contracts/thin authenticated bindings. Certify language-specific fixtures, independent distributions and truthful readiness. No per-language executor.
4. **Product integration.** Bind operation in AgentSam.app, CLI, web and RC/MCP with real authorization, receipts, progress, output and native approval UX. No separate Studio authority or shell engine.
5. **Measure and tune.** Compare batching, direct argv and typed deterministic operations; profile critical path and remove proven redundant work. Preserve safety/quality gates. Prove fresh install and cross-host conformance.
6. **Closure.** Follow docs/standards/DELIVERY_CLOSURE.md and normal release train. Code/contracts/docs/tests agree; test packaged builds and actual authorized user journey; record exact SDK/app/daemon/MCP versions and deployment proof. Do not call this document revision a shipped runtime; prune only safely merged clean branches.

Done means: Superbash is callable through supported languages and product faces with equivalent authorization and observable results; available native tools can be composed without unnecessary model round trips; measured cost and task success improve; real permissions, cancellation, isolation and receipts hold. No parallel runtime, duplicate authority or unsupported capability claims.

## Canonical references

- AGENTSAM.md, .agentsamrules, docs/architecture/SAM_KERNEL.md, docs/standards/DELIVERY_CLOSURE.md
- [Superbash local runtime contract](../engineering/SUPERBASH_LOCAL_RUNTIME.md): describes current implementation rather than the proposed integration; revise alongside verified contract changes.
- [Terminal & execution](../tools/terminal-and-execution.md)
- src/sam/adapters/local-script-runtime.js, local-script-store.js, src/sam/local-execution.js, src/sam/shell-host.js, src/sam/operation-packs/generated-v2/scripts.js and operation-pack.js
- packages/runtime-protocol/src/operations.js, packages/agentsam-contracts, apps/agentsam-go-worker/runtime/cmd/agentsamd/main.go, apps/local-studio/backend/server/routes/api/local-exec/run.post.ts
- python/README.md, python/docs/gaps.md, src/agent/responses-runner.js, src/agent/capability-adapter.js, src/telemetry, src/receipts, src/eval
