---
name: financial-modeling
description: "Build auditable scenario models with explicit assumptions, calculated financial statements, sensitivities and internal consistency checks."
---

# Financial modeling
## Procedure
1. Define model decision, horizon, time grain, currency and accounting convention. Separate inputs, calculations, statements and outputs; document every material assumption and source.
2. Construct operating schedules for volume, revenue, direct costs, overhead, investments, working capital and financing as applicable. Use signed cash flows consistently.
3. Link income, balance sheet and cash flows where needed; check assets = liabilities + equity, opening/closing cash linkage and retained earnings movements. Do not plug unexplained differences.
4. Create discrete scenarios and one/two-variable sensitivities around material uncertain inputs. Label nominal versus real amounts and period-specific discount rates. Avoid extrapolating beyond justified evidence.
5. Independently recompute selected cells, test zero/negative/boundary cases, reconcile totals and preserve model version. State which outputs change decisions.
## Deliver
Readable model with formulas and data lineage, assumptions ledger, scenario outputs, integrity checks and limitations. Avoid presenting forecasts as guaranteed results or statutory financial statements.
## Worked example or failure check
Test a forecast with zero new customer acquisition, negative cash in a stress scenario and delayed collections. A formula that divides by zero or silently creates cash fails model qualification.
## Reference
- [SEC financial statement guide](https://www.sec.gov/about/reports-publications/beginners-guide-financial-statements)
- [GAO cost estimating guide](https://www.gao.gov/products/gao-20-195g)
