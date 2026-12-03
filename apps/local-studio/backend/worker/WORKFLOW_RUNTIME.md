# Local Studio Workflow Runtime

The Workflow Canvas stores account-owned workflow definitions in D1 and delegates durable execution, scheduled wake-ups, pause, resume, termination and event waits to the Cloudflare Workflows binding.

## Supported graph behavior

The hosted runner currently executes these node kinds:

- agent — bounded JSON-in/JSON-out step using the configured Workers AI binding. It does not expose tools to the model.
- branch — routing-only step. Outgoing connections are evaluated against the initial input and prior step outputs.
- approval — durable human review gate. The run is marked waiting with waiting_reason=human_input; an account owner or admin can approve or reject it through the authenticated run API. Approval receipts are retained in agentsam_workflow_runs.metadata_json.
- output — validates and returns the selected result.

Supported connection conditions are always, status, field and branch. Field conditions use a bounded JSON path rooted at $ (for example $.prior_outputs.plan.parsed.reference_required) and the supported operators in workflow-edge-routing.js. Multiple outgoing connections need unique priorities and either a fallback or an exhaustive true/false pair. Rejected approvals do not follow an unconditional fallback.

Action, parallel and join nodes are intentionally not runnable in the hosted runner yet. The editor disables parallel/join choices and Analyze reports action nodes as unavailable until the registered tool executor is connected. Do not present these node kinds as executable.

## Durable controls

- POST /api/work/workflows/:id/analyze validates graph structure, supported node kinds, connection conditions, schemas and runtime bindings without executing steps.
- POST /api/work/workflows/:id/publish activates the exact saved revision.
- POST /api/work/workflows/:id/start creates or recovers an idempotent run.
- POST /api/work/workflows/:id/schedule creates a bounded future run.
- GET /api/work/workflows/:id/runs returns the account-scoped run history.
- POST /api/work/workflows/:id/runs/:runId/pause|resume|stop controls the Cloudflare Workflow instance.
- POST /api/work/workflows/:id/runs/:runId/approvals/:approvalId submits an owner/admin approval decision.

D1 stores the run receipt, immutable workflow revision reference, project association snapshot, output/error JSON and bounded approval history. Cloudflare Workflows owns the live execution state. The runtime dispatches workflow.started, workflow.completed and workflow.failed through the shared hook runtime.

## Project ownership

A project-bound workflow stores agentsam_workflows.project_id. The project must resolve through projects.account_id for the same account. Run creation snapshots the project ID into agentsam_workflow_runs.project_id; execution rechecks project ownership and initiating-user membership. Workspaces organize projects but do not grant access.

project.catch_up is a read-only context reader for a selected account-owned project and linked ticket evidence. It does not attach a workflow to a project; the workflow association is the persisted project_id field.

## Security and limits

- Account scope and membership are resolved on every request and again before execution.
- Run inputs and outputs are bounded JSON objects and validated against supported schemas.
- Runs are idempotent by account, workflow and idempotency key; account starts are rate-limited.
- Project evidence is read-only, account-owned and citation-checked.
- Approval events are bound to the pending approval ID, run, account and published revision. Only account owners/admins can submit decisions.
- Error receipts contain a safe summary rather than model output or provider secrets.

## Verification

Run the focused suite from apps/local-studio/backend:

node --test worker/workflow-edge-routing.test.mjs worker/work-workflow-runtime.test.mjs worker/work-workflows.test.mjs worker/work-workflows-cli.test.mjs worker/workflow-project-access.test.mjs
