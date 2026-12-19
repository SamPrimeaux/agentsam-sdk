---
name: developer-productivity
description: "Diagnose and improve engineering feedback loops, build/test time, delivery flow, developer experience and reliability without measuring individuals by activity."
---

# Developer productivity
## Procedure
1. Define actual developer tasks: environment setup, edit, build, test, review, deploy and recovery. Gather timings and user observations across representative environments.
2. Measure distributions of time to first successful task, feedback latency, blocked time, flaky tests and delivery performance. Separate active work from waiting and rework.
3. Trace bottlenecks using profiling, CI receipts, dependency analysis and environment comparisons. Avoid attributing delay to people without evidence.
4. Select intervention: incremental builds, test isolation, cache correctness, reliable setup, tool discoverability or smaller changes. Hold correctness and reliability constant; verify cold and warm paths.
5. Compare baseline and after-state across comparable workloads; monitor regressions and operating costs. Use DORA delivery metrics as system-level signals, not individual quotas.
## Deliver
Workflow measurement, root cause, targeted improvement, reproducible before/after benchmark and remaining bottlenecks.
## Worked example or failure check
Measure clean checkout setup, cold build and warm incremental build separately. A cache hit that serves stale output is a correctness defect even if the timing looks excellent.
## Reference
- [DORA software delivery performance](https://dora.dev/guides/dora-metrics/)
- [Google SRE toil and automation](https://sre.google/sre-book/table-of-contents/)
