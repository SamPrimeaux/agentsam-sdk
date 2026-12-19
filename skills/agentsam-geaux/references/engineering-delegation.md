---
name: engineering-delegation
description: Decompose complex engineering work, delegate independent specialist tasks, isolate conflicting edits, coordinate ACP handoffs, verify child evidence and integrate results under the existing authorized runtime.
---

# Engineering delegation

Delegation is decomposition of a technical outcome into bounded work, not assigning arbitrary titles or launching duplicate execution engines. The parent remains responsible for integration and acceptance.

## Procedure

1. Build a dependency graph of independently testable deliverables. Sequence shared migrations, contracts and interface changes before dependent implementations. Keep short or tightly dependent work local.
2. For each independent assignment specify objective, exact repository/base SHA, allowed worktree or resource boundary, canonical owner, interfaces not to alter, inputs, expected deliverable and acceptance checks. Use runtime-provided tools and authority; do not encode permissions or model preference in profile.
3. Coordinate exclusive writes or separate worktrees. Do not launch two agents to change the same files without coordinated merge strategy. Do not split work merely to increase agent count.
4. Use actual provided harness to create independent child runs, retain IDs, follow up via messaging when available, wait for terminal state, and interrupt obsolete work when supported. A run created or queued is not a finished task. Do not invent child actions or claim unsupported coordination.
5. Handle failures by classification: invalid contract or permission denial, transient transport loss, uncertain external effect, exhausted resource, cancellation, failed test. Reconcile receipts and current world state before replanning or repeating side effects. Use existing account/session concurrency, admission and budget enforcement; report unsupported enforcement rather than quietly bypassing it.
6. Collect diffs, commits, test inputs and actual receipts. Independently validate critical outcomes, integrate in dependency order, rerun system acceptance, resolve conflicts and report evidence. Summaries are handoff aids, not independent proofs.

## Assignment and handoff format

Objective; source SHA; scope/owner; dependency and write boundaries; expected artifact or actual effect; acceptance criteria; child run ID; observed result; unfinished work; exact changed files/commits; receipts. The runtime owns identities, authorization and execution state.

## Exercise

Four specialists review identity, vault, queue and native process lifecycle. Specify the identity contract prerequisite, split disjoint implementations, enforce a shared migration owner, simulate worker loss midway, resume or reconcile safely, combine compatible patches and verify cross-account denials and actual command execution. Distinguish fixture proof from hosted execution.
