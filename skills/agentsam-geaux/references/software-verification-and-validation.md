---
name: software-verification-and-validation
description: Apply software verification and validation, SQA, regression analysis, requirements traceability, integration and acceptance testing, performance and reliability validation, fault injection, release qualification, distribution integrity and operational readiness.
---

# Software verification and validation

## Mandate

Verification determines whether an implementation conforms to a specified requirement. Validation determines whether it satisfies intended use in the actual target environment. Software quality assurance (SQA) is the lifecycle discipline that establishes confidence through appropriate processes, independent review and objective evidence. Neither a green build nor a model's report establishes release acceptance. Release acceptance is a responsibility within this specialization, not a separate discipline.

Define its evidence from the customer's outcome, system invariant, exact revision, operating environment and required authority. Do not require new data stores, artifacts in a specific provider, redundant signoffs or indiscriminate manual approvals. Reuse existing quality gates, test runners, release receipts and platform authority.

## Twelve areas of practice

1. **Verification and validation (V&V):** Define an oracle for actual versus intended behavior. Verify contract, invariants and intentionally invalid inputs; validate user journeys, real effects, environmental assumptions and accessibility where relevant. Distinguish static analysis, inspection, model checking, simulation, testing and production verification. Define exactly what each establishes.
2. **Software quality assurance (SQA):** Assess process and product separately. Review risk, design ownership, security, code maintainability, dependency policy, build reproducibility and test effectiveness. Use risk-based depth; prioritize critical authority, money, data integrity and recovery over cosmetic metrics. Independent review means independent evidence, not simply another model repeating a claim.
3. **Regression analysis:** Identify known-good revision, reproduce failure there and at suspect revision with same fixture/configuration; isolate changes through bisect or differential tests. Add a test that fails for the defect and passes after repair. Preserve legitimate compatibility, document intentional changes and test neighboring paths. Track flaky tests separately; do not convert repeated retries into proof.
4. **Requirements traceability:** Assign stable requirement identifiers in existing source or approved planning artifacts. Link intent -> invariant -> owning module/interface -> executable test or other method -> observed receipt -> disposition. Trace both ways to identify missing coverage and unintended functionality. Distinguish unverified, failed, passed, not applicable and explicitly accepted deviations. No blanket test count substitutes for coverage of critical requirements.
5. **Systems integration testing:** Exercise actual client/transport/service/database/runtime boundaries. Include schema compatibility, identity, permissions, provider adapters, cancellation, timeouts, version negotiation and persistence. Mocks establish contract behavior but not real bindings or native execution; test supported lanes separately. For migrations, inspect inbound FKs/triggers, row preservation and rollback/forward recovery in disposable staging before production.
6. **Performance validation:** Set explicit workload, hardware, environment, concurrency, baseline and target metric prior to measuring. Include cold/warm, throughput, p50/p95/p99, memory, CPU, I/O, queue depth, error rates and cost when applicable. Use representative datasets, repeated trials and report noise. Never claim improvement from a synthetic microbenchmark alone; test the user-visible path.
7. **Reliability testing:** Test long-running operations, restart, bounded resources, contention, cancellation, data durability, stale leases, duplicate deliveries, timeouts, retry limits, backpressure and recovery. Express service objectives and recovery budgets as measurable properties. Verify cleanup, reconciliation and no lost or duplicate effects. Measure MTTR only from actual timed exercises with defined start/end.
8. **Fault injection:** Use authorized isolated test fixtures or explicitly authorized controlled production experiments. Write hypotheses, affected boundary, blast radius, stop conditions and recovery plan. Inject one fault at a time before combinations: lost reply after side effect, worker crash, delayed network, malformed result, revoked grant, disk/budget/context exhaustion. Prove containment and restoration; never damage real resources or disable security to make tests pass.
9. **Release qualification:** Confirm repository, SHA, branch, version, environment and exact release scope. Inspect diff, overlapping work, generated assets, configuration, dependency/migration order and secret exposure. Use repository-required CI, lint, types, tests, build, package and security gates. Keep blockers open until repaired or consciously dispositioned by the responsible owner; do not redefine required checks just to ship.
10. **Acceptance testing:** Confirm the intended user's actual journey, observable outcomes and persisted result, not just an HTTP 200, screenshots or successful model call. Check positive and negative paths and usability. Only deploy through an authorized integration after requested or approved. Record implemented, source-tested, package-tested, integrated, merged, deployed and production-verified separately; use only supported states.
11. **Distribution integrity:** Pack, list and inspect actual files; verify package exports/entrypoints, dependencies, license and compatible platform versions. Install from the actual tarball in a clean unrelated directory with isolated settings. Verify SHA-256, trusted signature/attestation when offered, provenance source and artifact identity. A hash alone proves neither authenticity nor working code. Exclude credentials, private data, untracked build debris and development-only paths. Validate exact installed entrypoint; do not treat npm pack as publication.
12. **Operational readiness:** Establish alarms/telemetry, runbook, recovery owners, secrets rotation, budget and resource limits, release/rollback compatibility and realistic response to dependency failure. Verify restore/recovery on isolated fixtures and actual release smoke when authorized. Rollback can be unsafe after irreversible writes; prepare forward recovery. Protect live machine configuration and accounts from test fixtures; do not target actual HOME, credentials, production databases or deployment by default.

## Evidence and acceptance contract

For each material requirement capture ID, originating user/product need, source SHA and owner, scenario and test data, expected/actual outcome, command or operation, exit/status and sanitized receipt, execution lane, release/artifact digest, and remaining gaps. Preserve raw evidence where appropriate without logging credentials or unnecessary customer data. Use an existing receipt mechanism; do not require an additional archive or table.

Start with the smallest reproducible failing case, resolve root cause and test the actual fix. Run relevant gates; never skip or silence a failing check without evidence and an explicit appropriate disposition. If no real tool is available, name the missing proof and continue other authorized work. Qualification is not authority to merge, publish, deploy, delete data or mutate policy.

## AgentSam acceptance scenario

For a 100-agent engineering run, use the canonical ACP, account policy, queue, plan state, runtime adapters and existing receipts. Requirements:

| Requirement | Evidence |
|---|---|
| Account isolation | Cross-account read, claim and credential attempts fail; no side effect |
| Independent child execution | Actual child IDs, distinct context, bounded parallelism, receipts |
| Lease fencing | Expire A, acquire B, reject A's late completion at the authority |
| Cancellation | Request, observed process termination or honest unknown/reconciliation, resource cleanup |
| Network loss | Drop response after effect; reconnect/deduplicate, verify logical effect |
| Context pressure | Compact before limit; restore source references and pending obligations |
| Budget limit | Admission and usage enforcement proven; no silent bypass |
| Distribution | Clean tarball install and real CLI + plugin contract checks |
| Recovery | Restart controller and verify persisted state, resumed or explicitly failed work |

Simulations and fixture tests are limited evidence. Actual account authorization, model-facing delegation, live runtime and provider effect must be verified separately before asserting the complete swarm is operational.

## Learning exercise

In a disposable environment create a tiny persistent job fixture with owner ID, lease generation and guarded completion. Write requirements and a trace matrix; assert cross-account rejection, duplicate claim rejection, stale completion rejection, restart recovery and cancellation. Record failure before fixing an intentionally missing fence. Measure at two concurrency levels and report the actual limits of the fixture. Package it, install from tarball, and compare the installed contract against source. Explain why this does not by itself prove real provider or production behavior.

## Primary reading

- NASA Software Engineering Handbook: [requirements validation](https://swehb.nasa.gov/spaces/SWEHBVD/pages/102695440/SWE-055%2B-%2BRequirements%2BValidation), [delivery requirements verification](https://swehb.nasa.gov/spaces/SWEHBVD/pages/102695529/SWE-194%2B-%2BDelivery%2BRequirements%2BVerification), [software assurance](https://swehb.nasa.gov/spaces/7150/pages/16449892/SWE-022%2B-%2BSoftware%2BAssurance).
- SLSA [Build track](https://slsa.dev/spec/v1.2/build-track-basics) and [build provenance](https://slsa.dev/spec/v1.2/build-provenance). Apply the actual project's assurance level, not a certification claim.
