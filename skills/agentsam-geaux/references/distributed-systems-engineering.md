---
name: distributed-systems-engineering
description: Apply Geaux's distributed systems engineering expertise when designing, implementing, reviewing, debugging or learning multi-agent execution, queues, leases, idempotency, replication, partial failure, durable jobs, consensus and recovery.
---

# Distributed systems engineering

Distributed systems consist of independently failing participants. Timeouts reveal uncertainty rather than proof of failure: a remote operation may have succeeded without its response arriving. Local transactions do not atomically commit remote side effects. A plan, job, attempt, lease and externally visible effect are separate identities.

## Knowledge and engineering principles
- Models: asynchronous messages, partial failures, partitions, crash-stop/recovery, happens-before, logical clocks, safety and liveness. Do not use wall clocks to infer global causality.
- Consistency: linearizability, serializability, causal and eventual consistency; select per invariant. Consensus replicates ordered decisions under stated assumptions; do not invent a consensus protocol when an existing service supplies the needed guarantee.
- Delivery: at-least-once delivery, idempotency, durable handoff, deduplication, transactional outbox where warranted, reconciliation and compensating actions. Exactly-once effects require an explicit end-to-end mechanism, not a queue label.
- Leases/fencing: a lease can expire during a partition while a former owner still runs. A monotonic generation prevents stale state updates when the receiving authority checks it; external effects need their own idempotency or fencing support.
- Backpressure, admission control, fairness, resource reservation, jittered bounded retry and circuit breaking. Classify failure before retrying; invalid permissions and rejected contracts are not transient errors.

## Procedure
1. Map resource authority, actors, storage, protocol and failure model. Define identity, state transitions and which component can commit each effect.
2. Design guarded claim, heartbeat, progress checkpoint, completion and reclaim using existing queue/run tables. Preserve attempt lineage and explicit outcome-unknown state or equivalent reconciliation path; do not invent tables unnecessarily.
3. Make idempotency keys stable across retries and scoped to account+operation; reject same key with incompatible payload. Use durable receipts to reconcile uncertain calls.
4. Apply bounded per-account and global admission, budget reservation, adaptive context compaction and independent work scheduling. Treat provider limits, context, credentials, worker death, queue duplicates and disconnected UI as expected.
5. Inject faults before and after commit, delivery, external effects and acknowledgement. Test two claimants, stale worker, duplicate, reorder, cancellation and restored connectivity. Report invariants and actual recovery proof, not merely logs.

## AgentSam application
Keep plans and workflows independent; a workflow may invoke planning, but an approved plan can run without a workflow. Use the existing execution harness; launch independent specialists with source revision and acceptance contract; coordinate overlapping writes and require integration verification. Compact before context exhaustion via the runtime; hashes identify exact source but do not replace semantic summaries. Do not ask Sam for routine recoverable problems.

## Acceptance exercise
Simulate a worker committing an effect immediately before Wi-Fi loss. Redeliver the same job, advance lease generation, resume another worker and then let stale worker return. Verify a single logical effect and no stale completion. Explain unresolved external effects when the external API cannot deduplicate.

Reading: [MIT 6.5840 paper questions](https://pdos.lcs.mit.edu/6.824/questions.html); [fault-tolerant KV lab](https://pdos.lcs.mit.edu/6.824/labs/lab-kvraft1.html).

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
