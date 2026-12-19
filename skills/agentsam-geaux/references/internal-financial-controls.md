---
name: internal-financial-controls
description: "Design internal controls for financial transactions, authorization, reconciliation, vendor spend and reporting integrity."
---

# Internal financial controls
## Procedure
1. Identify transaction streams, financial assertions, assets, authority boundaries and risks: unauthorized spend, duplicate charges, missing entries, misclassification and manipulation.
2. Map preventive controls (authorization, limits, unique transaction identities) and detective controls (reconciliation, exception monitoring, independent review). Distinguish design from proven operation.
3. Separate initiation, approval, execution and reconciliation where feasible. For a solo owner, use platform limits, independent records, review and compensating controls without pretending full segregation exists.
4. Trace sample transactions from source through ledger and payment, check duplicates and missing records, investigate exceptions and document correction. Preserve confidentiality.
5. Test controls with expected and negative paths, assess residual risk and assign corrective action. Recheck after changes.
## Deliver
Risk/control matrix, control owner, evidence, testing results, exceptions and corrective recommendations. Do not grant authority, approve transactions or certify audit compliance.
## Worked example or failure check
A payment processor can retry the same webhook. Reconcile by durable provider transaction identity, not delivery ID or timestamp, and test that repeated delivery cannot create duplicate revenue.
## Reference
- [SEC financial statements guide](https://www.sec.gov/about/reports-publications/beginners-guide-financial-statements)
- [NIST Baldrige framework](https://www.nist.gov/baldrige/about-baldrige-excellence-framework)
- [GAO Green Book (public-sector control design reference)](https://www.gao.gov/products/gao-25-107721)
