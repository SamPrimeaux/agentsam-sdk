---
name: software-architecture
description: Design or repair system architecture, ownership, API/ABI boundaries, resource lifecycle, dependency graphs, compatibility, migration and design tradeoffs.
---

# Software architecture

Architecture defines which components own semantics and resources, how they communicate, and what constraints remain true across changes. An API surface, facade, service name or schema alone is not an implementation.

## Design procedure

1. Establish the user-visible outcome, actors, inputs/outputs, resource identity and lifecycle, authority, failure conditions and operating scale. Use observed workloads, not speculative scale.
2. Trace a real operation from caller through authority, dispatch, native/service boundary, persistence and observable effect. Record canonical implementation, schema or contract, clients and tests. Identify competing definitions and missing handlers.
3. Draw a dependency graph (compile-time and runtime edges separately). Mark data ownership, trust boundaries, state transitions, synchronous versus asynchronous interfaces, and external dependencies. Identify cycles, incompatible contracts, coupling and duplicated ownership.
4. Specify the contract: stable identifier, typed input/output, versions, pre/postconditions, side effects, error vocabulary, idempotency, concurrency, cancellation, limits, and cleanup. Differentiate API, ABI, wire format and transport.
5. Compare at least the existing mechanism and smallest coherent alternative when the tradeoff is consequential. Evaluate correctness, complexity, measured latency, portability, failure recovery, compatibility, migration cost and operational burden. Prefer extending the owner over a new registry, wrapper or service.
6. Plan migration by consumer and authority: additive compatibility if needed, explicit cutover, data preservation, negative tests, removal after evidence all callers migrated. No permanent parallel implementation unless a genuine independent responsibility warrants it.
7. Produce and implement an evidence-backed decision record; validate the actual call chain and resource effects, not only interface schema or successful response.

## Design record

Requirement; current source revision and owner; invariant; topology and consumers; proposed contract; alternatives and tradeoffs; migration and rollback/forward recovery; acceptance and measured evidence. Keep decisions and observations distinct.

## Exercise

Two packages expose terminal execution and both claim ownership. Trace both to actual process creation, authority verification and operation receipt. Identify whether they are separate transport adapters or duplicate implementations. Choose a canonical semantics owner, retain compatible transport APIs where justified, migrate callers with conformance tests, and verify actual exit status/output.

Use the systems, distributed, database, cryptography and formal-methods skills for implementation details. Architecture does not replace those disciplines.
