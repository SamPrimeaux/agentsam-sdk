# ADR-0014: SamOS System Architecture and Runtime Authority

**Status:** Accepted
**Date:** 2026-12-17
**Decision type:** Foundational system architecture
**Implementation status:** Partial; acceptance of this decision does not establish implementation, distribution, or deployment readiness.

## Context

AgentSam has evolved from a portable SDK into an ecosystem of independently distributed applications, native engines, runtime implementations, and deterministic computational machinery. Previous descriptions of SamOS as an installed environment, execution spine, or orchestration layer capture only parts of its intended scope.

The long-term engineering objective is a programmable operational system that remains useful independently of AgentSam Desktop, the founder's infrastructure, or a particular model provider. Existing host operating systems retain their hardware-privileged kernel responsibilities.

## Decision

SamOS (sam.os) is the foundational, user-space computational and operational system built upon Systematic Autonomous Machinery (SAM). AgentSam is a product and developer ecosystem built upon that machinery. SamOS owns substantive system operation semantics and implementations, not merely script coordination.

- SamOS owns its operational kernel, operation registration and invocation semantics, resource abstractions, computational composition, state evaluation, initialization and verification.
- `@inneranimalmedia/runtime-protocol` is the canonical runtime subsystem for runtime selection, adapter contracts, dispatch and runtime lifecycle. It remains independently consumable; SamOS must not duplicate it.
- AgentSamClient and language SDKs expose system programming interfaces. CLI, RPC, MCP and application surfaces consume or project supported contracts; they do not establish competing execution authorities.
- Existing identity, grants, account policy, host enforcement, durable run ledgers and domain resource authorities retain their responsibilities. Architectural decisions never grant access.
- Native machinery implements actual computational and machine capabilities. Its language and interface boundaries are governed by [ADR-0015](ADR-0015-native-first-polyglot-computational-architecture.md).
- The [SAM kernel architecture](../architecture/SAM_KERNEL.md) defines the detailed system specification; this ADR records the durable decision and its rationale.

## Invariants

Resources are addressable. Operations are composable. Outcomes are observable. Authority is explicit. State is verifiable.

The following requirements must become executable conformance checks, applicable to each supported implementation and execution context.

| Requirement | Invariant |
| --- | --- |
| SAM-001 Resource identity | Resource and execution-environment identity are unambiguous. |
| SAM-002 Authority | Operations possess only legitimately granted authority. |
| SAM-003 Containment | Scoped execution cannot escape its authorized resource boundary. |
| SAM-004 Runtime integrity | Execute through the selected compatible runtime without silent fallback. |
| SAM-005 Isolation | Declared restrictions correspond to actual enforcement. |
| SAM-006 Determinism | Deterministic operations have documented reproducibility guarantees for equivalent relevant inputs and state. |
| SAM-007 Concurrency | Concurrent operations preserve shared-state integrity or report conflicts. |
| SAM-008 Integrity | Mutations enforce appropriate consistency and version conditions. |
| SAM-009 Observability | Results and lifecycle events reflect actual execution; receipts are evidence, not proof of every external effect. |
| SAM-010 Recovery | Blocking conditions provide legitimate remediation and safe reconciliation; resumed work revalidates authority. |
| SAM-011 Portability | Equivalent supported operations preserve semantics across languages and environments. |
| SAM-012 Distribution | Public artifacts satisfy the applicable implementation contracts. |

## Consequences

- Design system abstractions, lifecycle, authority, failure semantics and verification before expanding convenience APIs.
- Preserve existing functional machinery and public compatibility; audit implementations before introducing replacements.
- Products consume foundational interfaces and serve as real-world acceptance tests, not parallel system implementations.
- Independent installation, resource discovery, typed invocation, composition, observable execution, recovery and extension become system acceptance objectives.
- Track implementation and distribution evidence separately. Existing focused tests are a baseline, not proof of full conformance.

## Rejected alternatives

- Defining SamOS only as a desktop environment or orchestration wrapper.
- Reimplementing host OS kernels or requiring one host operating system.
- Defining runtime selection and dispatch independently in every product.
- Making an LLM the authority for deterministic system facts, permissions or execution results.

## References

- [SAM kernel architecture](../architecture/SAM_KERNEL.md)
- [SamOS product acceptance](../architecture/SAMOS_PRODUCT_MODEL.md)
- [Runtime execution plan](../architecture/SAM_RUNTIME_EXECUTION_PLAN.md)
- [Product composition and provider neutrality](ADR-0004-product-composition-and-provider-neutrality.md)
