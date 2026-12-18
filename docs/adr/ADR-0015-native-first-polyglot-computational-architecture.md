# ADR-0015: Native-First, Polyglot Computational Architecture

**Status:** Accepted
**Date:** 2026-12-17
**Decision type:** Systems implementation / interoperability / distribution
**Implementation status:** Partial; proposed bindings and support targets are not shipped-capability claims.

## Context

SamOS already has JavaScript system machinery, Rust resource inspection and geometry implementations, a Go machine daemon, C++ OCCT integration, and independently distributed Node and Python SDKs. These implementations are complementary, not automatically interchangeable.

The objective is language-independent computational semantics. A developer should be able to use the same underlying resource inspection machinery from supported language interfaces without reimplementing its algorithm or security guarantees.

## Decision

SamOS adopts native-first, polyglot, language-independent systems engineering. Choose the implementation language by the computational problem, correctness, resource usage, portability, isolation, maintenance and measured performance. Preserve existing working machinery. Native-first is not native-only.

| Language | Preferred responsibility | Existing foundation / target |
| --- | --- | --- |
| C | C-compatible ABI, host interfaces, native interoperability | Strengthening area; no standalone C engine claimed |
| C++ | Geometry, simulation, numerical processing, graphics and vision | OCCT integration; other engines require verification |
| Rust | Resource perception, integrity, state and safety-sensitive computation | Machine Core, CAD Kernel |
| Go | Concurrent services, processes, PTY, networking and distributed execution | agentsamd |
| JavaScript / TypeScript | System programming interfaces, operation composition, extensions and application integration | AgentSamClient and SAM kernel |
| Python | Independent programming interface, scientific computation and machine intelligence | Python SDK; native parity to verify |

Each capability has one authoritative semantic contract and an accountable implementation owner. Compatible alternative implementations are allowed when independently conformant. Bindings must not become competing algorithm, authorization or runtime authorities.

## Interoperability invariants

- Use versioned C-compatible ABI interfaces where in-process native interoperability is warranted. The C ABI is an interface convention, not a requirement that implementations be written in C.
- Define handle ownership and lifetime, allocation/free pairing, data layout and encoding, error representation, thread safety and cancellation. Do not let exceptions or panics escape unsupported ABI boundaries.
- Use versioned service or runtime protocols for out-of-process or distributed execution; an ABI is not a transport protocol.
- Enforce authorization, containment, resource limits and isolation at the appropriate trusted boundary. Native compilation alone does not establish security.
- Preserve runtime-protocol as the canonical runtime subsystem and SamOS as the operational kernel. Do not introduce language-specific dispatch authorities.
- Preserve independent distributions and documented supported targets. Verify installed artifacts, not just monorepo builds.

## First conformance milestone

Use existing Rust Machine Core resource inspection as the initial read-only computational reference. Inspect its public types, implementation and published artifacts; then verify supported Rust/CLI, Node and Python interfaces against the same bounded fixture and semantic assertions. C and C++ consumer bindings remain targets until implemented and verified.

Tests must cover resource identity, scope, classification, content hashes, evidence relationships, resource budgets, cancellation, cache freshness and errors where supported. Exclude explicitly documented volatile receipt metadata from equality comparisons.

Preserve Go agentsamd as the existing filesystem/process execution foundation. Native resource perception and filesystem mutation are distinct responsibilities.

## Consequences

- Establish release gates for supported architectures, binary dependencies, ABI compatibility, clean installation and actual invocation.
- Benchmark existing algorithms before migrating them for performance.
- Maintain a shared conformance corpus and test authorization failures, unsupported capabilities and partial failures.
- Build language bindings only where there is an established implementation and a useful public contract.
- Use existing package and runtime infrastructure rather than inventing parallel frameworks.

## Rejected alternatives

- Rewriting all JavaScript or Python in native languages without an engineering justification.
- Implementing the same computational algorithm independently in each SDK by default.
- Forcing distributed execution through an in-process ABI or forcing all local computation through HTTP.
- Assuming memory-safe languages alone enforce authorization or filesystem containment.

## References

- [SamOS system architecture and runtime authority](ADR-0014-samos-system-architecture-and-runtime-authority.md)
- [SAM kernel architecture and native interoperability](../architecture/SAM_KERNEL.md#native-first-language-independent-computation-2026-12-17)
- [Product composition and provider neutrality](ADR-0004-product-composition-and-provider-neutrality.md)
