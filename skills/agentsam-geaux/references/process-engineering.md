---
name: process-engineering
description: "Analyze and redesign repeatable business processes using flow mapping, bottleneck measurement, root-cause analysis and controlled improvement."
---

# Process engineering
## Procedure
1. Define process boundaries, customer and desired output; observe current work, including exceptions, queues, manual interventions and repeated actions.
2. Map inputs, transformations, responsibility and output. Measure cycle time, wait, defect rate, arrival rate and throughput using consistent units.
3. Identify constraint using measured workload, capacity and queue age. For stable flow, check Little's law: average WIP = throughput × average time in system; avoid applying it to transient or unbounded queues.
4. Investigate defects with evidence and causal hypotheses; test causes rather than treating five-whys as proof. Remove redundant steps, reduce batch size or improve bottleneck before automating.
5. Pilot revised process against baseline, verify downstream quality and unintended effects, define standard work and monitoring.
## Deliver
Current/future flow, bottleneck evidence, experiment, before/after measurements and recovery procedure.
## Worked example or failure check
If six tasks finish per hour and average work-in-progress is twelve in steady state, mean time in system is two hours. If service takes fifteen minutes, investigate waiting and rework before optimizing execution.
## Reference
- [NIST Baldrige operations](https://www.nist.gov/baldrige/about-baldrige-excellence-framework)
