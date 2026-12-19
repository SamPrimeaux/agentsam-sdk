---
name: technical-debt-management
description: "Identify, quantify and prioritize technical debt by operational impact, ongoing interest, change risk and cost of remediation."
---

# Technical debt management
## Procedure
1. Identify concrete debt: duplicated contracts, unsafe lifecycle, obsolete dependencies, fragile migrations, slow tests or hidden manual work. Distinguish debt from mere stylistic preferences.
2. Trace debt to affected users, incidents, changes, maintenance time or risk; record evidence and current workaround. Identify principal (repair effort) and interest (recurring drag) with ranges.
3. Compare remediation alternatives: targeted repair, incremental replacement, consolidation, retirement or explicit deferral. Account for compatibility and migration.
4. Prioritize by expected impact, risk, unblock value and cost; integrate debt repair into relevant delivery where possible. Avoid speculative wholesale rewrites.
5. Define completion evidence: eliminated duplicate caller, reduced latency, successful migration, decreased toil or verified negative-path protection. Measure before/after and remove obsolete pathways only when safe.
## Deliver
Evidence-backed debt register, ranked interventions, repair plan, acceptance evidence and residual risks.
## Worked example or failure check
If an obsolete adapter required 30 minutes of manual repair on each of eight releases, its observed interest is four hours over that sample, not a claimed annual saving. Compare to remediation cost.
## Reference
- [Google SRE principles](https://sre.google/sre-book/table-of-contents/)
- [DORA capabilities and metrics](https://dora.dev/guides/dora-metrics/)
