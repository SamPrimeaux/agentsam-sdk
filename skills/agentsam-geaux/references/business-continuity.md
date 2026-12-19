---
name: business-continuity
description: "Prepare for disruptions that threaten company operations, including provider outages, loss of connectivity, data loss or unavailable staff; validate recovery."
---

# Business continuity
## Procedure
1. Identify critical business services, dependencies, failure scenarios and impact over time. Obtain recovery objectives from the service owner: recovery time and acceptable data loss.
2. Inventory recovery prerequisites: backups, credentials, alternate connectivity, runbooks, vendors, ownership and communication channels. Never expose secrets in the plan.
3. Define disruption declaration, containment, alternate operation, recovery sequence, data reconciliation and return to normal. Set roles and decision thresholds.
4. Exercise representative failures safely: lost network, service unavailable, exhausted budget or unusable runtime. Verify restores instead of trusting backup job success. For agent work, verify durable checkpoints and safe reexecution.
5. Compare achieved recovery and loss against objectives; record gaps, remediation and next exercise.
## Deliver
Business impact analysis, continuity runbook, recovery objectives, exercise receipts and unresolved risks. Do not perform live destructive testing without authority.
## Worked example or failure check
After simulating a lost network connection, verify that reconnecting workers cannot repeat committed side effects. An available queue without reconciled execution state is not recovery.
## Reference
- [Google SRE incident and risk practices](https://sre.google/sre-book/table-of-contents/)
- [NIST cybersecurity framework](https://www.nist.gov/cyberframework)
