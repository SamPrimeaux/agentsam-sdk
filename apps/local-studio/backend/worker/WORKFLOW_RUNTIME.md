# Workflow Canvas execution

The signed-in Local Studio Worker uses the account-owned graph and run tables in its existing D1 binding. Cloudflare Workflows owns durable timing and instance controls via `CANVAS_WORKFLOW`. No second workflow database or cron poller is needed. The local Vite-only Canvas still edits drafts and does not pretend to execute them.

All paths below start with `/api/work/workflows`. The authenticated session identifies the actor; `account_memberships` identifies the accounts they may act in. Requests may select an account with `X-AgentSam-Account`; the header confers no privileges. Without it, the server uses the active member's verified default account, or their sole membership. No workspace is required. Existing GET lists account drafts and published graphs; PUT edits drafts for owners, admins or editors only. Grants are managed by owners or admins. Run receipts retain the initiating actor and the runner rechecks membership after a scheduled wake.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/context` | List the actor's active account scopes and identify the selected account, if any. |
| GET / PUT | `/project-access` | Inspect or explicitly grant/revoke the account's Project Catch-up reader. Owners and admins manage the grant. |
| POST | `/:workflowId/analyze` | Analyze the saved graph. Reports blocked steps, missing runtime bindings and account-scoped run totals, without running steps. |
| POST | `/:workflowId/publish` | Publish the exact saved `revision` if analysis passes. The published graph is immutable; duplicate it to edit a new draft. |
| POST | `/:workflowId/start` | Start the published graph with `{ "input": {} }`. |
| POST | `/:workflowId/schedule` | Schedule a single run with `{ "at": "<ISO timestamp>", "input": {} }` up to 30 days ahead. |
| GET | `/:workflowId/runs` | List recent account-owned runs with linked runtime status. |
| GET | `/:workflowId/runs/:runId` | Read observed status and the persisted result if complete. |
| POST | `/:workflowId/runs/:runId/{pause,resume,stop}` | Invoke the native instance control and report observed status. Stop does not reverse a model call already made. |

Commands require JSON. Start and Schedule require an `Idempotency-Key` header; reuse that key with the same inputs after an unconfirmed response. The workspace sends it automatically. A duplicate submission does not create another provider instance. Runs are capped at 20 starts per account per day. No run is created by publishing.

The supported execution lane is a linear chain of up to five **Agent** steps followed by **Output**, or an **Output** alone. Agent steps produce bounded JSON using the platform Workers AI binding; they cannot access tools or execute writes. Unsupported graphs, approval gates, external agent profiles, tool actions and conditional/fan-out edges remain editable drafts and are blocked from publication. Project Catch-up adds the selected Work project and up to 20 exact-ID linked tickets to the evidence after checking the account policy and the account-wide grant in the existing allowlist. The action is registered as `work.project.read` and is not externally dispatchable. It does not load any provider tokens. `projects.owner_account_id` is the explicit ownership column; a personal account can also read its own legacy rows if no other known account owns their tenant. Shared projects without explicit ownership and ambiguous legacy records must be reconciled before use. Migration 1417 does not backfill ownership or add an account grant. Per-run approvals, external actions and recurring schedules are not supported.

For verification, first run `node --test apps/local-studio/backend/worker/work-workflow-runtime.test.mjs` from the repo root. Then run `node apps/local-studio/scripts/smoke-workflow-runtime.mjs` to exercise the actual Workerd workflow engine against isolated local D1. After deploying to an authorized preview with the Workflow binding, exercise an Output-only draft (no model spend): analyze, publish, schedule, pause, resume, stop, then start a separate run and verify a completed D1 receipt. Next verify a read-only agent run with approved sample evidence. The local tests emulate the provider controls and do not establish that a hosted deployment succeeded.
