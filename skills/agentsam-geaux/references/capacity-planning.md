---
name: capacity-planning
description: "Forecast demand and service capacity, test concurrency limits, queues, staffing or compute saturation, and plan scaling against service objectives."
---

# Capacity planning
## Procedure
1. Define workload units, arrival patterns, peak duration, service time distribution and required latency or completion time. Separate interactive and batch demand.
2. Measure current service throughput, concurrency, utilization, quota, queue age and failure rate at realistic workload mixes. Find bottleneck resource; average utilization masks bursts.
3. Model demand scenarios, service capacity and headroom. For a simplified worker pool, theoretical capacity is workers / mean service time; apply empirical limits, retries and dependencies. For stable flow, use Little's law as a sanity check.
4. Load-test representative and failure conditions. Establish admission control, backpressure, prioritization, degradation and scale thresholds. Unbounded concurrency is not capacity.
5. Compare scale-out, workload reduction, scheduling and optimization by cost and service outcome. Reforecast as demand and actual service times change.
## Deliver
Capacity model, workload evidence, saturation point, headroom and scaling trigger with cost implications.
## Worked example or failure check
If measured worker service time is 30 seconds, ten workers have a theoretical 20 jobs/min capacity. A shared provider quota of 12/min caps system throughput below that; benchmark real workloads and retry overhead.
## Reference
- [Google SRE](https://sre.google/sre-book/table-of-contents/)
