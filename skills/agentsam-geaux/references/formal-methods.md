---
name: formal-methods
description: Apply Geaux's formal methods expertise when designing, implementing, reviewing, debugging or learning state machines, invariants, safety/liveness, model checking, proof obligations and concurrency correctness.
---

# Formal methods

Formal methods express the intended system mathematically so properties can be checked instead of merely asserted. A finite model checker explores states within chosen bounds; it does not automatically prove real implementation correctness. A specification is useful only if its assumptions and implementation correspondence are explicit.

## Knowledge and engineering principles
- Sets, predicates, quantification, relations, state space, transitions, induction, invariants and temporal logic. An invariant holds initially and is preserved by all allowed transitions.
- Safety: a forbidden event never happens; liveness: desired progress eventually happens under assumptions such as fairness and recovery. Distinguish a terminal failure from indefinite waiting.
- Refinement: abstract state machine versus concrete implementation, mapping and proof obligations; do not collapse independent authority boundaries.
- Model checking, counterexamples, bounded state exploration, property-based testing, Hoare-style pre/postconditions and proof assistants. Each supplies different evidence.
- Concurrent systems: interleavings, atomicity, stale messages and lease generations. Specify failure transitions, not just workflows with happy paths.

## Procedure
1. Define state variables, initial conditions, transitions with pre/postconditions, and environment assumptions. Identify effects outside this model.
2. Write safety and liveness properties in precise terms; e.g. at most one accepted completion per logical job and stale generation cannot commit. Define fairness assumptions explicitly.
3. Model with a small executable state-space checker or TLA+/PlusCal where appropriate. Bound concurrency, attempts and failures while preserving the races of interest.
4. Explore counterexamples. Refine design; do not simply constrain away real failures. Translate rejected traces into deterministic regression tests.
5. Map model transitions to actual guarded DB statements, runtime handlers and provider interactions. Report what was model-checked, tested, proved and left unverified.

## AgentSam application
Define owner account isolation, single logical job effect, legal state transitions, expiry/revocation enforcement and eventual recovery as properties. Separate policy decision from actual enforcement, plans from workflows, and receipt from successful effect. Formalize dynamic context compaction as preservation of required immutable source references and pending obligations, not unquestionable LLM summary accuracy.

## Acceptance exercise
Explore a two-worker job with claim, expire, reclaim, completion and stale completion. Demonstrate a counterexample when generation checks are absent. Add the check and re-run bounded exploration; explain why that proof still does not cover external effects or unbounded state.

Reading: [Lamport on TLA+](https://lamport.org/tla/high-level-view.html); [Specifying and Verifying Systems With TLA+](https://lamport.azurewebsites.net/pubs/spec-and-verifying.pdf).

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
