# Agent trace and evaluation

This Canvas graph imports into the existing account-owned agentsam_workflows registry.
It is an evidence-review workflow, not a second evaluation store or a hosted evaluator.
A caller runs representative cases before/after against identical saved records, the SDK
grades observed behavior against the same fixture, and the workflow records review.
Its output is a caller-graded comparison summary, never a release authorization.

## Run the bundled example

From the SDK checkout:

    T=templates/workflows
    node bin/agentsam eval grade --fixture "$T/agent-trace-example.fixture.json" --evidence "$T/agent-trace-example.baseline.observations.json" --json > baseline.json
    node bin/agentsam eval grade --fixture "$T/agent-trace-example.fixture.json" --evidence "$T/agent-trace-example.candidate.observations.json" --json > candidate.json
    node bin/agentsam eval compare --baseline baseline.json --candidate candidate.json --json
    node bin/agentsam eval workflow-input --fixture "$T/agent-trace-example.fixture.json" --baseline baseline.json --candidate candidate.json --json > review-input.json

The candidate deliberately repeats a lookup. Its grade, comparison and workflow-input
commands return exit 1 while still writing the complete JSON. The example observations
are synthetic, not OpenAI API requests. For AgentSam's built-in script-driven suite,
run eval replay before and after and use src/eval/fixtures/agent-replay.json with
workflow-input instead.

## Capture real application observations

Save a fixture with an id, immutable records, and cases with unique IDs and expected
named JSON checks. Inject the same fixture records into the tool implementations for
both versions. Capture actual values at model/tool/handoff/approval boundaries;
do not fill missing values from expected answers. An evidence file has fixture_sha256
(the SHA-256 of the exact saved fixture bytes), source (agentsam, openai, external),
and cases with id, observed (named values), optional run_id and trace_id. Capture opaque
IDs for correlation; never include tokens, raw provider state, full history or credentials
in the review payload. Use booleans to verify variable provider IDs relate correctly
instead of expecting literal response IDs. A null value is distinct from no observation.

For an OpenAI agent or your own app, the application should capture:
- final answer and expected tool invocation/results, using mock/saved records;
- which specialist owns the next turn, history or session continuity, or response-ID
  chaining (one chosen continuation strategy, not both);
- pending approval, absence of unapproved side effects, and whether resumable state
  was actually saved/reloaded. Test both approved and rejected resumption separately.
- trace/run IDs from the authorized tracing system, not secrets or account credentials.

Application observers are responsible for accurately collecting these observations.
The SDK independently compares them with the same saved fixture, but does not fetch,
authenticate, or attest to the provider's original trace. Keep raw reports in a private
authorized evidence location. The workflow summary retains IDs, failed check names,
change types and SHA-256 of JSON.stringify(report), not observed values. Reviewers
must verify those references and hashes against the actual reports.

## Import and use

    node bin/agentsam workflows create "Agent trace and evaluation" --template agent-trace-evaluation
    node bin/agentsam workflows review "Agent trace and evaluation"

The built-in template ships with the SDK. To use a customized graph, pass --from instead. This creates an account draft using the authenticated Canvas API; it is not enabled
until reviewed and published through the existing workflow UI. Do not import again
if that name/key already exists. After publication, start the workflow using its
existing authenticated POST /api/work/workflows/<workflow-id>/start API with body
{"input": <contents of review-input.json>} and a unique Idempotency-Key for the
baseline/candidate pair, or the corresponding registered workflow execution tool.
Both reported-pass and reported-failure routes require human review. Rejected
approval cancels the run; approved review preserves the actual reported verdict.
Workflow completion means review completed, not that the candidate passed.

## Persistence ownership

agentsam_workflows / nodes / edges and agentsam_workflow_runs / agentsam_execution_steps
own the graph and review record. agentsam_approval_queue owns the decision. The
existing agentsam_eval_suites / cases / runs and agentsam_model_eval_observations
own first-party evaluation records; use the existing authorized eval recording path
for these, not direct D1 inserts. agentsam_agent_run / events, agentsam_tool_call_log
and agentsam_hook_execution own runtime evidence. Trace/run references in this
workflow are opaque caller-provided references and are not automatically joined to
tenant-scoped eval tables. The current template does not ingest OTLP, mirror
provider traces, or create eval-run rows: a registered evaluation execution capability
and authorized ingestion/identity mapping are needed for that hosted automation.

## Superbash jobs

`agentsam workflows create "Superbash job" --template superbash-job` creates a
draft action routed by capability `terminal.execute` and exact operation
`sam.superbash`. The account-owned RC registry row must be active and the RC
plugin connected. Supply `connection_id`, absolute `cwd`, `script`, and an
explicit `timeout_ms` shorter than the workflow-step timeout. Review the exact
source and destination before approving. The execution receipt links the
terminal job and retained output; a nonzero exit or timeout fails the action.

For a hook-triggered job, configure the action's `config.action_input` with
the same four literal fields in the published workflow revision, and change
the graph input schema to accept the existing event envelope
(`event`, `payload`, `hook`). Select that published workflow in the existing
account hook editor. Hook event data is **never** substituted into script
source. A hook may start a workflow but cannot authorize a shell run; the
exact input and revision must still be approved. Do not use a lifecycle hook
that points back to the same workflow. Never place credentials in a script
or workflow input; they can be retained in the graph and review evidence.

For repeatable evals, use `src/eval/fixtures/superbash-receipts.json` with the
existing eval grade/compare/workflow-input commands. Capture actual
`operation`, `status`, `ok`, `exit_code` and whether the returned source hash
matches the script bytes. Capture run/trace references when available.
The CLI grades observations, not manually supplied verdicts. The example
test runs real local Bash; hosted receipt provenance still requires an
authorized run. The inline RC transport is bounded to 20 KB after shell
encoding; for larger jobs compose existing reviewed versioned scripts on
the selected machine. The local SAM artifact operations remain separate
until an explicit remote artifact binding is verified.
