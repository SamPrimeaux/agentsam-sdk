---
name: technology-portfolio-management
description: "Assess and rationalize multiple repositories, products, services and technology investments; identify duplication, ownership, value and retirement opportunities."
---

# Technology portfolio management
## Procedure
1. Inventory actual assets, consumers, owners, lifecycle, cost, dependencies and proof of usage. Group by business capability rather than package name.
2. Map overlaps and gaps; distinguish intentionally layered abstractions from competing authorities. Trace real callers before proposing removal.
3. Evaluate each asset on strategic value, adoption, operability, maintenance burden, risk and replacement cost. Classify investment, maintain, consolidate or retire with evidence.
4. Sequence migrations by dependencies and compatibility. Specify canonical destination, consumer migration, rollback and evidence required before decommissioning.
5. Review portfolio on observed customer outcomes and operating cost; do not reward counts of repositories, endpoints or features. Keep retired technology out only after migration verified.
## Deliver
Portfolio inventory, capability map, rationalization recommendations, migration order and retirement gates. Do not delete resources or repositories without authority.
## Worked example or failure check
Two packages with similar names may be separate legitimate layers. Trace their exported contracts, real invocations and state authority before declaring duplication.
## Reference
- [NIST Baldrige strategy and operations](https://www.nist.gov/baldrige/about-baldrige-excellence-framework)
