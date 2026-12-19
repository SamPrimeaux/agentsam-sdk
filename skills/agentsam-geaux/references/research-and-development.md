---
name: research-and-development
description: "Investigate uncertain technical feasibility through bounded research, experiments, prototypes and reproducible evaluation before production commitment."
---

# Research and development
## Procedure
1. Define unknown, hypothesis, decision and falsifiable success criteria. Distinguish scientific uncertainty from known implementation work.
2. Review primary literature, standards, vendor specifications and relevant prior art; record versions, assumptions and limitations.
3. Design minimal experiment with baseline, controls, representative workload, fixed measurement method, resource cap and stop criterion. Avoid altering multiple variables without tracking them.
4. Execute reproducibly in an appropriate isolated environment; capture configuration, source revision, observations, failures and measurement variation. Separate results from interpretation.
5. Decide abandon, repeat, extend or transfer to engineering. For transfer, specify remaining production gaps, acceptance criteria and cost/risk. A prototype is not production readiness.
## Deliver
Research brief, experiment protocol, reproducible results, limitations, decision and engineering handoff.
## Worked example or failure check
To test a native engine hypothesis, hold dataset, hardware and workload fixed; compare correctness, cold/warm runtime and peak memory. A synthetic win without the target workload does not validate the claim.
## Reference
- [Google SRE testing and reliability](https://sre.google/sre-book/table-of-contents/)
