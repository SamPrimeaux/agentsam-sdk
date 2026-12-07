# @inneranimalmedia/agentsam-goap

Portable GOAP control-plane contracts for AgentSam.

This package does not define a second GOAP database. It maps stable logical ports onto tables AgentSam already owns.

| Logical port | Existing authority |
| --- | --- |
| BlackboardStore | agentsam_plans (plan-scoped) / agentsam_workspace_state (repository-scoped) |
| GoalStore | agentsam_tickets |
| EventStore | agentsam_ticket_events |
| PlanStore | agentsam_workflows, agentsam_workflow_nodes, agentsam_workflow_edges |
| PlanRunStore | agentsam_workflow_runs |
| ActionRunStore | agentsam_executions, agentsam_execution_steps |
| ApprovalPort | agentsam_approval_queue |
| QueuePort | @inneranimalmedia/agentsam-queue-control |
| RuntimePort | agentsam.runtime.v1 / terminal runtime adapters |
| EvidencePort | evidence snapshots and execution receipts |

The core package imports no Wrangler, Cloudflare, SQLite, Postgres, Tauri, filesystem, or terminal implementation. Those are adapters.

`projectGoapWorld()` is the deterministic perception seam: callers supply the required account and active plan/TODO, plus optional repository facts, knowledge freshness, and bounded evidence. A repository is never required for ordinary planning. With no repository, the plan row stores the GOAP blackboard; with a repository, the repository workspace state remains available for code-specific work.

## Frozen v1 contracts

- agentsam.blackboard.v1
- agentsam.goal.v1
- agentsam.goap.action.v1
- agentsam.goap.plan.v1
- agentsam.goap.world.v1
- agentsam.event.v1

Database ticket statuses stay unchanged. The package maps them to logical goal states:

- backlog -> proposed
- active -> active
- blocked -> blocked
- in_review -> verifying
- shipped -> satisfied
- abandoned -> cancelled

## Realtime and durability rule

Blackboard mutation is compare-and-swap on a monotonically increasing revision. Events are append-only and expose opaque string cursors. The adapter owns the physical cursor prefix, so callers do not depend on SQLite/D1 rowid, Postgres sequences, or a future stream backend.

Cross-store state changes must go through MutationPort. Goal activation updates blackboard revision, ticket status, and the activation event as one adapter-owned atomic operation. The D1/SQLite adapter therefore requires db.batch() for mutation operations.

The Memory adapter is the conformance/reference adapter. The D1/SQLite adapter targets the common prepare/bind/first/all/run binding shape. Local SQLite supplies a transactional batch shim; Cloudflare D1 supplies batch natively.

Ticket events carry account_id, optional repository_id, and optional plan_id. The ticket-join adapter remains available for older event-table layouts and resolves ownership through the ticket.

A GOAP scope always requires account_id. repository_id is optional; when omitted, plan_id is required and the blackboard is persisted directly on that account-owned plan. Repository-backed blackboards use repository_join by default, verifying code_repositories.account_id rather than trusting caller scope.

<!-- agentsam:trademark-notice -->
> Independent project. Not affiliated with, endorsed by, or sponsored by Cloudflare, Inc. or by any other company whose products are named here. Cloudflare is a registered trademark of Cloudflare, Inc. Other names are trademarks of their respective owners. See [TRADEMARKS](https://github.com/SamPrimeaux/agentsam-sdk/blob/main/TRADEMARKS.md).
