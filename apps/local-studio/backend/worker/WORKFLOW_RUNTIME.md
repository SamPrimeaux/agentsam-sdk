# Workflow Canvas execution

The signed-in Local Studio Worker uses the account-owned graph and run tables in its existing D1 binding. Cloudflare Workflows owns durable timing and instance controls via `CANVAS_WORKFLOW`. No second workflow database or cron poller is needed. The local Vite-only Canvas still edits drafts and does not pretend to execute them.

All paths below start with `/api/work/workflows`. Existing GET lists owned drafts and published graphs; PUT still edits drafts only.

| Method | Path | Behavior |
| --- | --- | --- |
| POST | `/:workflowId/analyze` | Analyze the saved graph. Reports blocked steps, missing runtime bindings and account-scoped run totals, without running steps. |
| POST | `/:workflowId/publish` | Publish the exact saved `revision` if analysis passes. The published graph is immutable; duplicate it to edit a new draft. |
| POST | `/:workflowId/start` | Start the published graph with `{ "input": {} }`. |
| POST | `/:workflowId/schedule` | Schedule a single run with `{ "at": "<ISO timestamp>", "input": {} }` up to 30 days ahead. |
| GET | `/:workflowId/runs` | List recent account-owned runs with linked runtime status. |
| GET | `/:workflowId/runs/:runId` | Read observed status and the persisted result if complete. |
| POST | `/:workflowId/runs/:runId/{pause,resume,stop}` | Invoke the native instance control and report observed status. Stop does not reverse a model call already made. |

Commands require JSON. Start and Schedule require an `Idempotency-Key` header; reuse that key with the same inputs after an unconfirmed response. The workspace sends it automatically. A duplicate submission does not create another provider instance. Runs are capped at 20 starts per account per day. No run is created by publishing.

The supported execution lane is a linear chain of up to five **Agent** steps followed by **Output**, or an **Output** alone. Agent steps produce bounded JSON using the platform Workers AI binding; they cannot access tools or execute writes. Unsupported graphs, approval gates, external agent profiles, tool actions and conditional/fan-out edges remain editable drafts and are blocked from publication. Project catch-up currently requires caller-supplied evidence; it validates citation IDs and URLs but does not fetch project data on its own. Recurrence is not supported.

For verification, first run `node --test apps/local-studio/backend/worker/work-workflow-runtime.test.mjs` from the repo root. Then run `node apps/local-studio/scripts/smoke-workflow-runtime.mjs` to exercise the actual Workerd workflow engine against isolated local D1. After deploying to an authorized preview with the Workflow binding, exercise an Output-only draft (no model spend): analyze, publish, schedule, pause, resume, stop, then start a separate run and verify a completed D1 receipt. Next verify a read-only agent run with approved sample evidence. The local tests emulate the provider controls and do not establish that a hosted deployment succeeded.
