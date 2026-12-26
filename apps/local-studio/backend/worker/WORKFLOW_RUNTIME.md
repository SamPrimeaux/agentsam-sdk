# Local Studio Workflow Runtime

The Workflow Canvas stores account-owned workflow definitions in D1 and delegates durable execution, scheduled wake-ups, pause, resume, termination and event waits to the Cloudflare Workflows binding.

## Supported graph behavior

The hosted runner executes these node kinds:

- `agent` — bounded JSON-in/JSON-out step using the configured Workers AI binding. It does not expose tools to the model.
- `branch` — routing-only step. Outgoing connections are evaluated against the initial input and prior step outputs.
- `approval` — durable human review gate. The run is marked waiting with `waiting_reason='human_input'`; an account owner or admin can approve or reject it through the authenticated run API. When linked to an action node, the approval binds to the exact registered tool, capability, operation, resource ID/revision and published workflow revision.
- `action` — invokes one account-installed tool through the shared Local Studio `createLocalStudioPluginRuntime` dispatcher. The tool must be active, non-degraded, installed and connected, have an active required capability mapping and persisted tool policy, and be supported by a registered Local Studio dispatcher. Routed capability selection must resolve to one exact tool; pinned selection stores the registered tool ID. The previous step's JSON output is passed as arguments and checked against the tool's registered input schema. The tool result is checked against its registered output schema and becomes the next step's input.
- `parallel` — starts two or more unconditional paths together. Set `config.max_concurrency` to limit how many run at once (default: all).
- `join` — closes exactly one `parallel` step and passes on an object keyed by each path's first node key.
- `output` — validates and returns the selected result.

Parallel paths must be separate, contain at least one step, and all end at the same join. They cannot contain `parallel`, `output` or approval steps, or an action that needs approval, because a run holds one pending approval at a time. If a path fails, the others still finish and then the run fails; inside a path only an explicit `status: failed` connection handles a failure.

`workflow-parallel.js` holds these graph rules and the fan-out without any Cloudflare or D1 dependency. Cloudflare Workflows is the only engine implemented.

Action dispatch currently supports installed remote MCP catalog plugins (OAuth-backed), the Cloudflare API Runtime dispatcher, Completeful native execution, PrimeTech procedure execution and the Vectorize native dispatcher. A registered tool without a supported Local Studio dispatcher is shown as unavailable and cannot pass Analyze. Other transports must receive a real adapter before being enabled; no generic HTTP fallback is used.

Supported connection conditions are `always`, `status`, `field` and `branch`. Field conditions use a bounded JSON path rooted at `$` (for example `$.prior_outputs.plan.parsed.reference_required`) and the supported operators in `workflow-edge-routing.js`. Multiple outgoing connections need unique priorities and either a fallback or an exhaustive true/false pair. Rejected approvals do not follow an unconditional fallback.

## Capability, policy and credential checks

Before Analyze/publish and again immediately before dispatch, Local Studio verifies:

- The exact tool is still installed and active for the workflow account.
- The selected capability remains active and is connected to that tool through a required `agentsam_tool_capabilities` mapping.
- The requested operation is present in the mapping's `operations_json` (or is the exact registered tool/handler key when no operation list exists).
- The tool has a persisted `agentsam_tool_policy` row and its effective risk/access class is evaluated against `agentsam_account_policy`.
- Account denies, MCP/network restrictions and max-risk policy still allow execution.
- The initiating user is still an account member allowed to run workflows.
- The owning plugin is enabled, connected/credentialed and not in a blocked health state.

Selecting a pinned tool or exact capability in an account-owned workflow is a workflow-scoped allowlist for that definition/revision. Explicit account deny grants still override it. Mutating capabilities, write access, tool-level confirmation/approval flags and account-policy review requirements always create a durable approval gate; the editor's optional approval toggle can add a gate but cannot remove one.

Credentials are never stored in workflow node configuration. Remote OAuth tools resolve their encrypted plugin grant through the existing plugin runtime/Vault path. Completeful native tools use the existing account provider credential resolver and Vault. The workflow runner does not accept API keys from node config or introduce provider-specific environment variables.

## Durable controls and receipts

- `POST /api/work/workflows/:id/analyze` validates graph structure, schemas, action registry readiness, capability mappings and runtime bindings without executing steps.
- `POST /api/work/workflows/:id/publish` activates the exact saved revision.
- `POST /api/work/workflows/:id/start` creates or recovers an idempotent run.
- `POST /api/work/workflows/:id/schedule` creates a bounded future run.
- `GET /api/work/workflows/:id/runs` returns account-scoped run history and action receipts.
- `POST /api/work/workflows/:id/runs/:runId/pause|resume|stop` controls the Cloudflare Workflow instance.
- `POST /api/work/workflows/:id/runs/:runId/approvals/:approvalId` submits an owner/admin approval decision.

D1 stores the run receipt, immutable workflow revision reference, project association snapshot and output/error JSON in `agentsam_workflow_runs`. Every executed graph node (agent, branch, approval, action and output) is recorded in the existing `agentsam_execution_steps` ledger, linked directly by `workflow_run_id` and `account_id`; legacy generic executions continue using nullable `execution_id`. Per-node sequence, attempt, orchestration key, tool/capability identity, authorized operation, resource identity, approval, result, failure and duration are recorded there. Inputs, outputs and errors are redacted before persistence. `agentsam_approval_queue` owns approval state and points to the same execution step; `agentsam_tool_call_log` remains the tool telemetry ledger and correlates through `workflow_run_id` and `execution_step_id`. The Cloudflare Workflow owns live execution state. The runtime dispatches `workflow.started`, `workflow.completed` and `workflow.failed` through the shared hook runtime.

## Project ownership

A project-bound workflow stores `agentsam_workflows.project_id`. The project must resolve through `projects.account_id` for the same account. Run creation snapshots the project ID into `agentsam_workflow_runs.project_id`; execution rechecks project ownership and initiating-user membership. Workspaces organize projects but do not grant access.

`project.catch_up` is a read-only context reader for a selected account-owned project and linked ticket evidence. It does not attach a workflow to a project; the workflow association is the persisted `project_id` field.

## Security and limits

- Account scope and membership are resolved on every request and again before execution.
- Run inputs and outputs are bounded JSON objects and validated against supported schemas.
- Runs are idempotent by account, workflow and idempotency key; account starts are rate-limited.
- Project evidence is read-only, account-owned and citation-checked.
- Approval events are bound to the pending approval ID, run, account, execution step, exact tool/capability/operation/resource and published revision. `agentsam_approval_queue` is the decision authority; only account owners/admins can submit decisions.
- Provider credentials are resolved by existing Vault-backed dispatchers, not copied into workflow definitions.
- Error receipts contain a safe summary rather than model output or provider secrets.

## Verification

Run the focused suite from `apps/local-studio/backend`:

```sh
node --test worker/workflow-edge-routing.test.mjs worker/work-workflow-runtime.test.mjs worker/workflow-action-runtime.test.mjs worker/workflow-execution-steps-migration.test.mjs worker/work-workflows.test.mjs worker/work-workflows-cli.test.mjs worker/workflow-project-access.test.mjs
```
