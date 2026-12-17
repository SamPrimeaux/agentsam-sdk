# SAM Runtime and AgentSam SDK Execution Plan

Status: Historical implementation plan and 2026-12-06 verification snapshot; ownership clarified 2026-12-17. Revalidate historical blockers against the current checkout before acting.
Scope: `src/sam/`, ACP integration, public JavaScript/Python SDKs
Decision: SamOS owns operation execution semantics and its kernel; runtime-protocol owns runtime selection, adapter contracts, dispatch and runtime lifecycle; AgentSamClient is the public resource-oriented SDK; ACP owns durable agent run lifecycle. See [system charter](SAM_KERNEL.md).

## Architecture boundaries

- **SamOS** owns the isolated operation registry, pack binding, operation-handler invocation, input/output validation, host authorization enforcement, cancellation context, and normalized execution results. Runtime selection and runtime dispatch use canonical runtime-protocol bindings; no parallel runtime selector or dispatcher.
- **AgentSamClient** exposes discovery, inspection, invocation, and resource-oriented APIs. It does not call operation handlers directly.
- **ACP** owns durable run identity, queueing, dependencies, approvals, events, cancellation, and run history. A run being accepted is not proof that its objective or operations executed.
- **Capability/plugin adapters** expose external integrations. Their grants and host policy remain authoritative; installing an operation pack does not grant access to account resources.
- **Operation packs** provide versioned operation contracts and handlers. They are not a second installer or a second authorization registry.

## Batch 1 — Runtime execution foundation

### Implemented in the historical working tree (revalidate current state)

- Added `SamOS.execute()` as the single local handler-dispatch boundary.
- Moved registered-operation dispatch out of `AgentSamClient.invoke()`.
- `AgentSamClient` now creates an instance-local SamOS registry from the bootstrapped operation catalog; subsequent registry changes in one client do not leak into another.
- Registered writes and operations with declared authority requirements fail closed when no trusted authorization provider is available.
- Host authorization runs after input validation and before handler execution.
- CMS, authoring, CAD, evidence, and generated operation packs retain their own trusted identity resolution, resource-level authorization and approval checks. Generic host/client policy is an additional gate; a caller cannot replace a configured denial.
- Added output-schema validation where an inline output schema is declared.
- Added explicit lane checks. A declared remote/platform lane is rejected unless a real lane adapter is bound; SamOS never silently runs that work locally while claiming it ran remotely.
- Added cooperative cancellation context and a pre-cancelled short circuit.
- Added an optional receipt-persistence hook. Without a configured persistence adapter, the SDK does not claim that a local receipt is durable.
- Added regression tests for isolated registries, no direct client handler dispatch, fail-closed authorization, validation-before-authorization, output validation, unsupported lanes, cancellation, and receipt persistence.

### Still required before Batch 1 is complete

- Audit every installed operation pack for accurate `risk`, `sideEffects`, `auth`, and capability metadata.
- Bind explicit authorization providers for every production host and remove remaining operation-specific authorization duplication where the same decision is already enforced by SamOS.
- Add active cancellation and timeout enforcement for handlers that cooperate with `AbortSignal`; never report a timed-out write as stopped if the underlying work is still running.
- Add a canonical error taxonomy, request/correlation IDs, idempotency behavior for mutations, and progress events.
- Prove the local runtime with the full SDK suite and production-host integration tests.

## Batch 2 — ACP durable execution

Historical blocker reported in the 2026-12-06 checkout (not a current finding): `createAgentRunJobHandler` is exported and covered by tests, but its only code references are its definition/export and tests; no production queue consumer binds it. `createRootRun()` writes an `agent.run` job, while `AgentSamClient.run()` starts that control-plane job and returns a queued handle. The Local Studio Worker entrypoint has no matching `queue()` consumer.

- Locate the canonical production queue/consumer before adding any new queue or worker.
- Bind that consumer to the existing `createAgentRunJobHandler` and the real model-agent executor.
- Route actual SAM tool execution through the SamOS executor established in Batch 1.
- Persist operation/run/step receipts through the existing execution ledger and artifact infrastructure.
- Stream lifecycle/progress events and enforce real cancellation, retries, and timeout semantics.
- Prove that `run()` moves from queued to executing to a terminal state and returns only executor-persisted artifacts.
- Verify that the CLI, Local Studio, desktop host, MCP, and SDK observe the same run state.

## Batch 3 — Public developer SDK

- Organize AgentSamClient around stable resource namespaces: `sam.operations`, `sam.packs`, `sam.runs`, `sam.runtimes`, `sam.artifacts`, `sam.agents`, and `sam.diagnostics`.
- Provide typed result/error contracts and stable API compatibility guarantees.
- Keep convenience namespaces as wrappers over the same canonical executor.
- Make local and remote clients share the same operation contracts and result envelope.

## Batch 4 — Independent operation-pack lifecycle

- Define a versioned operation-pack manifest with runtime compatibility, dependencies, operation IDs, and entrypoint integrity.
- Reuse the existing application/package distribution mechanism for installation and verification.
- Add load, inspect, compatibility, conflict detection, unload, and upgrade lifecycle to SamOS.
- Keep install separate from activation and permission grants.
- Prove that two SamOS instances can load different versions or conflicting operation IDs without cross-instance mutation.

## Batch 5 — Runtime parity and release

- Add real machine and cloud runtime adapters; never infer runtime availability from an operation's declared lane alone.
- Add Python SDK parity over the same versioned contracts.
- Publish compatibility and conformance tests for local, machine, cloud, and provider-backed execution.
- Release only after end-to-end execution and receipt proofs pass.

## Non-goals

- No competing operation registry, authorization database, credential class, or execution ledger.
- No replacement of AgentSam's native agent runtime with a parallel vendor agent framework.
- No host rebuild dependency for independently installed operation packs.

## Verification snapshot (2026-12-06)

- Focused SAM/CAD/evidence/authoring/PrimeTech procedure suite: **338 tests, 332 passed, 6 skipped, 0 failed**.
- SDK unit shard: **368 passed, 0 failed**.
- CLI shard: **312 passed, 0 failed**.
- Terminal/runtime mock shard: **69 passed, 0 failed**.
- ACP suite: **25 passed, 1 failed**. The remaining failure is the unchanged `acp-runtime-registry.test.mjs` expectation that a Cloudflare Sandbox adapter resolves to `cloudflare_sandbox`; current code resolves `agentsamd`.
- Full standard integration shard is currently blocked by the unchanged `storage-architecture.test.mjs` assertion that Local Studio's Worker config must not contain `durable_objects`, while the checked-in config declares the AgentSam machine relay Durable Object. Neither file was changed by this runtime work.

These failures are recorded as existing integration/architecture mismatches, not attributed to the SamOS execution changes. They must be reconciled before claiming a clean full-suite release.
