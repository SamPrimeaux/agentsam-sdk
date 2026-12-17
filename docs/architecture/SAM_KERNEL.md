# SAM Kernel — Systematic Autonomous Machinery

**Status:** Existing locked vocabulary and seed contracts (2026-09-25); expanded system design direction (2026-12-17). Target architecture is not a release-readiness claim.  
**Product:** AgentSam (`@inneranimalmedia/agentsam-sdk`)  
**Machinery:** SAM = **Systematic Autonomous Machinery**

This document is the canonical architecture for the SamOS system and its public operation interface. It does **not** replace `AGENTSAM.md` runtime agent law or the existing host authorization contract.

## System charter (2026-12-17)

**SamOS (sam.os)** is the long-term systems engineering project behind AgentSam: a programmable, distributed operational system that implements durable computational machinery for managing resources, executing and composing operations, observing state, and verifying outcomes across existing operating systems and execution environments. It operates in host user space; it is not a replacement for the host kernel. AgentSam is a product and developer-facing ecosystem built on that machinery, not the limit of its purpose.

**Resources are addressable. Operations are composable. Outcomes are observable. Authority is explicit. State is verifiable.**

The goal is to create software machinery whose usefulness survives any particular application, model provider, transport, or hosted deployment. System quality is determined by computational correctness, explicit contracts, portability, composability, security, recoverability and independent reproducibility. Scripts and graphical applications are consumers and extensions of the system, not substitutes for its primitives.

### Ownership and boundaries

- SamOS owns substantive operational machinery: operation registration and invocation semantics, resource and execution abstractions, state evaluation, composition and verification. Existing implemented behavior and proposed subsystems must be distinguished.
- `@inneranimalmedia/runtime-protocol` is the canonical runtime subsystem for selection, adapter interfaces, runtime dispatch and lifecycle; it remains independently consumable. SamOS must not duplicate its runtime machinery.
- AgentSamClient is a public system programming interface, not a second executor. CLI, MCP, RPC, Python and application surfaces are projections of supported contracts.
- Go `agentsamd`, Rust Machine Core and Node machinery have complementary responsibilities to verify against their actual implementations. Do not presume they are interchangeable terminal executors. Host OS retains hardware-privileged process, memory and device management.
- Existing identity, account policy, grants, resource ownership, durable run ledgers and domain services retain their legitimate authority. A shared system contract is not permission to bypass security or duplicate durable stores.

### System specification program

Each chapter must record existing code, computational model, public contract, invariants, dependencies, failure semantics, limitations and tests. Status below is preliminary from the December 17 audit, not exhaustive verification.

| Domain | Baseline / starting point |
|---|---|
| 01 Object model | Partial — protocol/sam, runtime-protocol |
| 02 Kernel internals | Core exists — src/sam/os.js |
| 03 System operation interface | Core exists — client.js, define.js |
| 04 Execution and process model | Partial — SAM, ACP, agentsamd |
| 05 Resource ownership and lifetime | Audit required — runtime registry, native machinery |
| 06 Concurrency and scheduling | Audit required — queues, ACP, workflows |
| 07 Filesystem and storage | Partial — runtime filesystem and storage adapters |
| 08 Runtime and native machinery | Partial — runtime-protocol, native/ |
| 09 IPC and distributed communication | Partial — SAM bridge, RPC/MCP, transports |
| 10 Security and isolation | Partial — identity, grants, account and host policy |
| 11 Initialization and lifecycle | Partial — ensureOS(), createSamOS() |
| 12 Failure and recovery | Partial — agentsam-errors, SAM results/activity |
| 13 Deterministic intelligence and planning | Core exists — decision/, planning/ |
| 14 Extension and packages | Partial — operation packs and registry |
| 15 Language interoperability | Partial — Node, Python, Rust, Go |
| 16 Distribution and compatibility | Partial — registries and CI |

### First engineering milestone

Specify the object model, operation execution semantics and initialization/readiness transitions against existing implementations. Then verify one vertical slice from an independent SDK install: initialize, discover a resource, register and invoke a typed operation, compose its output, observe evidence and exercise a recoverable failure. Use a real supported local and remote environment where available. Do not infer readiness from registration; distinguish binding, health, capability, authority and approval. A receipt or hash alone is not proof of an external side effect. Preserve public compatibility and distinguish confirmed implementation from design targets.

Follow the [product acceptance model](SAMOS_PRODUCT_MODEL.md) for consumer journeys; keep release fixes independent of the full specification program.

---

## Naming (non-negotiable)

| Term | Meaning |
|------|---------|
| **AgentSam** | Product / SDK / CLI / platform |
| **SamOS (sam.os)** | User-space programmable operational system; the long-term systems project |
| **SAM** | **Systematic Autonomous Machinery** — the computational machinery of SamOS |
| **`sam`** | Conventional client variable for that machinery — **not** a human identity or owner name |
| **`sam.invoke()`** | Universal normalized execution doorway |

Docs and comments prefer:

- “SAM resolves the registered operation…”
- “AgentSam executes the operation through SAM…”

Never:

- “Sam will decide…”
- anthropomorphic `sam.ask()` / `sam.think()` as public verbs

---

## Hierarchy

```text
@inneranimalmedia/agentsam-sdk
│
├── AgentSamClient   (sam)
│     ├── session: login / logout / whoami
│     ├── runtime: status / configuration
│     └── SAM: invoke / describe / discover + domain modules
│
├── SAM Kernel
│     auth · schemas · policy · execution lanes · events · errors · receipts
│
├── Modules (brand, repository, knowledge, security, cad, cms, …)
│     register operations into the kernel — they do not own a second runtime
│
├── Operations · Capabilities · Tools · Skills · Pipelines · Providers · Contracts
└── Projections: TypeScript · CLI · MCP · HTTP · Python · Workbench · docs
```

**CLI is a projection, not the source of truth.** Canonical identity is the **operation ID**.

---

## Four seed primitives

| Primitive | Role |
|-----------|------|
| `defineSamOperation()` | Register one operation (schemas, lanes, model policy, handler) |
| `sam.invoke(id, input, options?)` | Execute any registered operation |
| `sam.describe(id)` | Metadata / schemas / requirements without execution |
| `sam.discover({ query })` | Compact operation cards before schema hydration |

Domain ergonomics are projections of `invoke`:

```js
await sam.brand.scan({ root: '.' });
// ≡
await sam.invoke('brand.scan', { root: '.' });
```

---

## Vocabulary

| Kind | Meaning |
|------|---------|
| **module** | Domain namespace (`brand`, `repository`, `cad`) |
| **operation** | User-callable capability (`brand.scan`) |
| **tool** | Bounded executable primitive (often agent-facing) |
| **skill** | Procedural knowledge / instructions |
| **pipeline** | Ordered composition of operations/tools |
| **capability** | Declaration of what the runtime can perform |
| **provider** | Adapter to an external/local implementation |
| **contract** | Portable schemas / types / vocabulary |

Do not flatten everything into “tools.”

---

## Operation contract (normative)

Every externally callable AgentSam capability:

1. Has **one** canonical operation ID (`module.action` or `module.subsystem.action`)
2. Declares typed **input** / **output** schemas
3. Declares **execution** metadata: lanes, `model: never|optional|required`, network, side effects, risk
4. Is invokable through **SAM** (`invoke`) and projected to CLI / MCP / HTTP without renaming authority
5. Returns a **SamResult** envelope (`data` + `receipt` + optional evidence/artifacts/usage)

Alias ≠ authority. Human CLI aliases (`agentsam inspect`, `agentsam sca`) remain; internal ID stays `repository.inspect` / `security.scan`.

**Contract ownership:** `@inneranimalmedia/agentsam-contracts` owns the portable `AgentOperationContract`, `AgentToolDefinition`, operation result/receipt types, and their source JSON Schemas. `src/sam/types.js` aliases the shared types for SAM; `defineSamOperation()` calls `assertAgentOperationContract()` before binding a host handler and does not create a second portable schema. `src/tools/registry.js` validates tool definitions through the package's `assertAgentToolDefinition()`. Public `protocol/sam/*.schema.json` and `protocol/tools/*.schema.json` files are tested mirrors of package-owned schemas. Domain packages add their own semantics as extensions; CMS does this in `@inneranimalmedia/agentsam-cms`.

### Session vs operations

`login`, `logout`, `whoami`, shell preferences, and help are **client/session/runtime** controls. Do not force them through `sam.invoke('auth.login')`.

---

## Result envelope

```ts
interface SamResult<T> {
  schema: 'agentsam.result.v1';
  operation: string;
  ok: boolean;
  data: T;
  receipt: SamReceipt;
  evidence?: unknown[];
  artifacts?: unknown[];
  usage?: { provider_calls: number; cost_usd?: number; /* … */ };
  warnings?: unknown[];
}
```

`data` is what the caller asked for. `receipt` records execution evidence; external effects require appropriate independent verification.

---

## Execution policy (AI is a lane, not the API)

`choice()` / `predicate()` / `score()` (future `sam.machine.evaluate`) mean **bounded classification**, not “send to GPT.” Runtime may satisfy via rules, cache, heuristics, local models, or remote models under policy.

Operations declare `model: never | optional | required` so `$0` machinery is machine metadata, not README prose.

---

## Seed operations (first migration set)

| Operation ID | CLI projection | model |
|--------------|----------------|-------|
| `repository.inspect` | `agentsam inspect` | never |
| `brand.scan` | `agentsam brand scan` | never |
| `security.scan` | `agentsam security scan` | never |
| `terminal.exec` | (runtime / tools) | never |
| `cad.blender.inspect` | `agentsam cad blender inspect` | never |
| `codebaseindex.ingest` | `agentsam codebaseindex` / `ingest` | optional |

Pipeline alias for host escalation: `sam.codebaseindex.index.run`.

Handlers reuse existing implementations. New work asks: **What module owns this operation?**

---

## Script operations — Superbash ($0 machinery for repetitive work)

`sam.superbash`, `sam.script.save` and `sam.script.get` are kernel operations (generated-v2 pack; registered through the shell adapter when a trusted identity and Bash are available). They exist so repetitive, deterministic work is **scripted once and referenced by hash** instead of being re-reasoned by a model every turn. Runtime, approval and security contract: `docs/engineering/SUPERBASH_LOCAL_RUNTIME.md`.

| Operation ID | Effect | Authorization | model |
|--------------|--------|---------------|-------|
| `sam.script.save` | `script_artifact_write` — immutable versions, compare-and-swap `expectedVersion` | script write permission | never |
| `sam.script.get` | read — one immutable version, scoped to account / actor / installation | script read permission | never |
| `sam.superbash` | `shell_execution` — inline `script` **or** `scriptArtifactRef` (exactly one) | execution grant, bound to the exact artifact + cwd | never |

### Lane order — cheapest correct lane first

1. An existing deterministic operation (`repository.inspect`, `security.scan`, …).
2. A saved script run by `scriptArtifactRef` — the model sends a ~100-byte reference, not the script.
3. An inline script — save it the second time it is needed.
4. A model — only for judgment: classification, writing, design, ambiguous diagnosis.

### Digest contract

A script returns **one bounded JSON line** — `schema`, counts, top-N items, `truncated` — never raw logs or diffs. The model reads the digest; the evidence stays on disk. A non-zero exit is a structured failure that still returns the digest and the receipt. Starter library: `scripts/superbash/` (`repo-state`, `worktree-sweep`, `diff-digest`, `leftovers`, `gate-digest`) — read-only, zero-argument, covered by `test/integration/superbash-digests.test.mjs`.

### What the receipt proves

`execution.model_used === false` and `usage.provider_calls === 0`, plus `scriptHash`, exit code and duration. The same `scriptHash` in the same cwd against the same repository state gives the same answer; memoizing on that key is a host option, not something the runtime provides.

### Promotion path

inline script → saved script → **named operation** in the module that owns the domain (`module.action`, `model: never`, the digest as its output schema). A script that humans and models both run repeatedly belongs in a module, not in a prompt.

### Boundaries (normative)

Bash is **not** a sandbox. No profile/rc files; environment stripped of API keys and cloud credentials; cwd confined to the authorized root (symlinks resolved); bounded time and output (defaults: 120 s, 256 KiB, 200 KB script); redacted diagnostics. `idempotencyKey` is a correlation hash, **not** exactly-once — hosts must not retry an uncertain run. Work that needs real isolation requires a separately consented isolated executor; do not downgrade to this runner to save cost.

---

## Go / agentsamd (next lane — Slice H)

Local durable machine service (`agentsamd`) owns PTY, jobs, local invoke — **not** a Tauri rewrite. `AGENTSAM_API_KEY` authenticates **remote/platform** operations; local capabilities stay key-optional. Tauri may later consume the same daemon.

See: Go Worker product lane already live; expand carefully.

---

## Related files

| Path | Role |
|------|------|
| `packages/agentsam-contracts/src/operations.ts` | Portable operation contract and SAM result/receipt types |
| `packages/agentsam-contracts/src/tools.ts` | Portable tool definition and runtime contract guard |
| `packages/agentsam-contracts/schemas/` | Canonical operation, tool and result JSON Schemas |
| `protocol/sam/operation.schema.json` | Public mirror of the package-owned operation schema |
| `protocol/sam/result.schema.json` | Public mirror of the package-owned operation result schema |
| `protocol/tools/agent-tool-definition.v1.schema.json` | Public mirror of the package-owned tool schema |
| `protocol/sam/registry.seed.json` | Seed operation registry |
| `src/sam/` | Kernel registry + `AgentSamClient` / `invoke` / `describe` / `discover` |
| `protocol/capabilities/manifest.json` | Existing capability cards (migrate into ops over time) |
| `src/sam/operation-packs/generated-v2/scripts.js` | `sam.superbash` / `sam.script.*` handlers |
| `src/sam/adapters/local-script-runtime.js` · `local-script-store.js` | Local Bash runtime and versioned script store |
| `docs/engineering/SUPERBASH_LOCAL_RUNTIME.md` | Superbash runtime, approval and security contract |
| `scripts/superbash/` | Starter digest scripts (one JSON line each) |

---

## Anti-patterns

- Building a miniature runtime inside each package
- Making `systemOne()` / chat APIs the flagship surface
- Letting CLI command strings define internal operation IDs
- Requiring `AGENTSAM_API_KEY` for local inspect/merkle/security
- Documenting APIs by hand that should be projections of the registry
- Asking a model to re-derive a deterministic sweep (git state, gate results, diff statistics) every turn instead of running a saved script
