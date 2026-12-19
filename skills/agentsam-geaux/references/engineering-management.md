---
name: engineering-management
description: "Coordinate engineering delivery, people or agent teams, engineering quality, ownership, dependencies and sustainable execution."
---

# Engineering management
## Procedure
1. Establish engineering outcome, source of truth, acceptance criteria, system ownership, available skills and execution authority.
2. Decompose work along real boundaries; assign clear task contracts, interface assumptions, verification duties and handoff requirements. Isolate independent changes; coordinate shared writes and schema migrations.
3. Allocate capacity for delivery, maintenance, review, support and incidents. Manage queues and dependencies; protect focus rather than maximizing individual activity.
4. Review evidence at integration points: working contracts, test receipts, actual runtime behavior and remaining risk. Track delivery speed and stability together; investigate systemic causes of delay.
5. Resolve blockers using canonical processes. Escalate only genuine decisions, missing authority or unavoidable conflicts; avoid making agent context exhaustion a human approval problem. Capture handoff and verify recovery.
## Deliver
Engineering delivery plan, accountable ownership, integration evidence, blockers, corrective actions and acceptance disposition.
## Worked example or failure check
A swarm performing an identity rebuild should use nonoverlapping task contracts, controlled integration and negative-path tests for tenant/account boundaries. A count of completed child runs is not system acceptance.
## Reference
- [DORA software delivery metrics](https://dora.dev/guides/dora-metrics/)
- [Google SRE](https://sre.google/sre-book/table-of-contents/)
