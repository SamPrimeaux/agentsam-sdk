---
name: finops
description: "Operate technology cost management across cloud, model providers and infrastructure; attribute usage, forecast spend, investigate anomalies and optimize cost per useful outcome."
---

# FinOps
## Procedure
1. Gather authorized billing exports, metered usage, resource inventory, account attribution, prices and period. Normalize currencies/units, retain provider distinctions and reconcile to invoice totals.
2. Attribute costs to account, product, environment and workload via durable identifiers. Explicitly report shared or unattributed costs. Do not infer billable tokens from context size alone.
3. Separate rate, usage, workload mix, retries and idle spend. Track cost per completed outcome alongside latency, reliability and quality; establish forecast and anomaly thresholds.
4. Investigate anomalies by resource, provider, SKU, run and time. Consider idle-resource removal, right-sizing, caching, routing, batching and commitments; validate performance and correctness before adopting.
5. Apply cost controls using existing authorized runtime mechanisms: reservations, quotas, budget ceilings, admission, reconciliation and graceful degradation. Compare realized savings net of migration and quality costs.
## Deliver
Reconciled cost allocation, anomaly analysis, prioritized optimizations with verification, forecast and guardrail gaps. Do not claim savings from theoretical rates alone.
## Worked example or failure check
A cheaper model that doubles retry attempts can raise cost per accepted task. Compare total provider spend, successful outcomes, accuracy and latency for matched workloads.
## Reference
- [FinOps framework forecasting](https://www.finops.org/framework/capabilities/forecasting/)
- [FinOps unit economics](https://www.finops.org/framework/capabilities/unit-economics/)
