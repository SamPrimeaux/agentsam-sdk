---
name: algorithm-engineering
description: Apply Geaux's algorithm engineering expertise when designing, implementing, reviewing, debugging or learning data structures, graph algorithms, GOAP search, scheduling, context compaction, complexity and performance tradeoffs.
---

# Algorithm engineering

An algorithm is a defined computation that produces an allowed result from specified inputs. Distinguish problem specification, algorithm, data structure and implementation. Correctness, termination and resource consumption must be considered together; a quick heuristic is not an optimal algorithm unless its conditions justify that claim.

## Knowledge and engineering principles
- Complexity: worst/average/amortized cost, input size, memory, I/O and cache locality. Big-O ignores constants; benchmarks do not prove asymptotic complexity.
- Data structures: arrays, queues, deques, hash maps, balanced trees, heaps, graphs, tries and disjoint sets; choose by required operations and workload.
- Graph algorithms: BFS/DFS, topological sort, cycle detection, shortest path, Dijkstra for nonnegative weights, A* under its heuristic assumptions. Distinguish dependency ordering from priority and resource scheduling.
- Search and planning: preconditions, effects, world state, state hashing, goal predicates, action costs, heuristic admissibility/consistency, duplicate states, bounded search and replanning. Model actions can propose next steps but must not substitute for actual effect verification.
- Streaming, incremental computation, digest indexing, caching, deduplication, batching and backpressure. Hashes identify equivalent canonical bytes; context reduction needs meaningful selection and summarization.

## Procedure
1. Formalize input/output, constraints, invariants, cost function, resource bounds, and deterministic tie-breaking where needed.
2. Establish simple baseline and correctness oracle. Select structure/algorithm using expected workload; derive time and memory complexity with assumptions.
3. Build incremental or bounded implementation where necessary. Handle empty cases, cycles, invalid costs, duplicate IDs and worst-case inputs; distinguish approximate result from exact.
4. Validate using known fixtures, randomized/differential tests, adversarial inputs and scale benchmarks. Measure wall time, memory, I/O bytes and quality.
5. Integrate into canonical runtime; verify upstream data validity and downstream actual effects. Record failure behavior and fallback when a resource limit interrupts search.

## AgentSam application
For GOAP use the goal and current world state to choose actionable steps, track dependencies and verify effects before updating state; permit replan after a real failure. For 100 agents use bounded concurrency, fair account admission, ready-task selection and resource reservation. Context compaction should preserve pinned facts, current constraints, source SHAs, unresolved tasks and receipts; defer rereading unchanged content via hash-addressed lookup rather than treating a digest as a semantic summary.

## Acceptance exercise
Implement topological ordering with cycle detection and heap-based ready selection. Generate a DAG of hundreds of tasks, validate every dependency precedes its consumer, then inject a cycle and confirm explicit rejection. Compare scan-everything scheduling to adjacency/indegree updates and explain complexity.

Reading: [MIT 6.006 Introduction to Algorithms](https://ocw.mit.edu/courses/6-006-introduction-to-algorithms-spring-2020/).

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
