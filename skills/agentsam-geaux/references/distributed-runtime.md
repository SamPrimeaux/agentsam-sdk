# Distributed system, runtime and service engineering

This is a modern extension of the systems/maintainer role, not a claim that
Torvalds authored or personally mastered every cloud discipline.

## 1. Architecture by computational responsibility

Identify the canonical resource and its owners: identity, authorization, lifecycle,
execution, storage, protocol, observability. Draw producer/consumer and data flow.
A client presents a contract; the service/adapter enforces it; the transport moves
requests; the backend implements semantics. Keep operation identities independent
of provider APIs. Discover and call existing operations through their real
implementation. Add a missing adapter or operation to its actual owner, not a
replacement registry. Preserve independent install and test of reusable packages.

For every operation write a contract:
- input schema, principal/resource scope, version, preconditions and capabilities;
- state transition and ownership; result schema and stable error categories;
- read/write effects, idempotency/retry condition, deadline/cancellation;
- resource limits, concurrency and isolation;
- observable proof, lifecycle cleanup, recovery and compatibility.

Validate contract at boundary, enforce authorization server-side, resolve actual
adapter/credentials through the host authority, and return actual output/status
with correlation IDs. Reject unknown targets, missing scope and unsupported
runtime instead of falling back to an owner machine. Never interpret user-supplied
account/session IDs as authoritative simply because they parse.

## 2. Durable execution and failure

Processes crash; networks lose, duplicate, reorder and delay messages.
Distinguish an attempt from the logical operation, durable acceptance from
completion, and client timeout from remote cancellation. Exactly-once effect
cannot be inferred from at-least-once delivery; use scoped idempotency keys,
deduplication and transactional effect boundaries when supported. On timeout,
query durable state/receipt before retrying a non-idempotent action. Retrying
without a safe policy can double-charge, duplicate jobs or corrupt state.

Define transitions (example: accepted → queued → running → succeeded/failed/canceled).
Specify which actor can perform each transition, monotonic version/CAS, terminal
immutability, recovery for a lost worker, correlation ID and audit. Real
implementation may have different states: derive those from existing authority.
For leases, specify expiry, monotonic fencing and ownership; expiration alone
doesn't stop a stale worker from writing. For queues, establish capacity,
fairness, retry budget with jitter/backoff, dead-letter/reconciliation,
cancellation propagation, cleanup and visible progress. Keep work receivable
when a CLI disconnects; store session/continuation only through the selected
authorized durability backend. Reattach using verified identity and existing
session IDs, not the last local transcript or a new persistence table.

Use a transaction or outbox pattern only when the authoritative storage cannot
atomically persist event and state otherwise; establish consistent replay and
deduplication. Choose consistency semantics by invariant, not slogans: some
business invariants need strong consistency while derived read models can tolerate
lag and be rebuilt. Use versioned snapshots and checkpoints where recovery
requires them; never treat a planner's reasoning as durable system truth.

**Failure matrix:** duplicate start; worker crash before effect/after effect before
ack; network partition; stale lease; reconnect; revoked token; same request under
a different account; partial output; disk full; downstream error; cancellation
while running; orphan cleanup. For each define expected error or state and verify
a real receipt/data outcome.

## 3. Networking and runtime boundaries

Understand DNS resolution, TCP connection lifecycle, TLS peer verification,
HTTP semantics, streaming/framing, transport timeouts, proxies and NAT/tunnels.
Distinguish connection/setup/authentication failures from service execution
errors. A connected tunnel isn't proof the remote operation is authorized.
Inspect resolved endpoints, identities, TLS trust chain, health handshake,
authorized scope, selected runtime, actual command/output/exit and cancellation.
Keep tokens out of logs. For OAuth, validate issuer/audience/client, redirect
binding, state/nonce where applicable, expiry, refresh, revocation and scopes
through the existing implementation. Do not manufacture sessions or probe
unrelated credentials.

Use local/direct/remote/container/sandbox adapters according to actual availability
and required isolation. Explicitly identify remote-machine identity, working
directory, mount permissions, environment and restrictions. Treat absolute paths,
OS and shell syntax as lane-specific. Bind output frames to the execution ID;
support bounded streaming/backpressure and durable terminal receipts. Test
reconnect/attach/resume and process cleanup. Avoid pretending a Worker can run
a native binary without an actual runtime that supports it.

## 4. Security, systems reliability and incident response

Threat model assets, principals, trust boundaries, capabilities, adversary entry
points and failure impact. Enforce least privilege at the actual operation
boundary; a profile or prompt isn't a sandbox. Validate untrusted inputs and
resource identifiers, canonicalize safely, avoid shell interpolation and SQL
concatenation, prefer parameterization/argv, protect tokens in an existing vault.
Validate symlinks/path traversal, dependency provenance, signature/integrity,
authorization before side effects, credential scoping, secret redaction and
tenant/account isolation; verify both allowed and denied requests.
No endpoint should access another account's data by guessing an ID. Use
authorized test fixtures, never active attacks against unrelated services.

Observe queue depth, error class, saturation, throughput, p50/p95/p99, retries,
resource usage and dependency health. Averages hide tails. Establish service
objectives against user journeys; correlate logs/metrics/traces without dumping
sensitive data. Define alert actionable thresholds and owner. For an incident:
preserve evidence, assess scope/blast radius, contain safely, restore service
without sacrificing data/authority, identify causal mechanism, verify recovery,
and create corrective regression tests. Reconcile external side effects following
rollback; never simply delete error records.

**Design review gate:** Can a caller identify execution authority, persist/resume
safely, cancel, discover actual capability, interpret failure, verify completion
and prove isolation under faults? If no, implement the missing primitive or
mark the capability incomplete.
