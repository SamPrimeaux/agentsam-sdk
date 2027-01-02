# Provider tools and conversation compaction

Canonical capability schemas stay in `protocol/`. The Responses runner validates
selected schemas before any paid pre-turn compaction or inference. Provider
adapters also compile at their HTTP boundary for direct SDK callers.

`src/providers/tool-schema.js` owns a bounded supported JSON Schema dialect:
objects, scalar types/enums, arrays and nested anyOf, with supported scalar bounds.
It strips annotation metadata without confusing schema keywords with property
names. OpenAI/Grok strict projections close every object and make optional
properties required-and-nullable. The runtime restores those optional nulls to
omission before invoking canonical handlers. Gemini uses its JSON Schema field,
`parametersJsonSchema`, not the incompatible OpenAPI `parameters` field.

Unknown/unsupported validation keywords, refs, dynamic dictionaries, malformed
required arrays, missing array items and invalid types fail locally with the
provider, tool and schema path. This is deliberately not a general JSON Schema
compiler: adding refs/compositions requires a tested projection, not dropping
validation keywords or changing strict mode. Provider/API acceptance still needs
live integration evidence; local validation cannot prove model availability or
all future provider restrictions.

`knowledge.search` has a real schema for text, bounded search limits, semantic
selection and generation. Runtime-owned cwd is injected by the runner.

## Interactive compaction

- `/compact` uses the selected active session/model's existing native `compact()`.
- `/compact status` reports support, active context, canonical threshold,
  automatic state and the latest receipt.
- `/context` includes the same model-policy threshold and compaction support.
- `/session` and `/usage` include provider compaction usage/cost in cumulative totals.

The exact returned output is canonical continuation input. It may contain both
ordinary provider-returned items and encrypted items; it must not be filtered to
only encrypted items, decoded, or turned into a homemade summary. A dedicated
session record in the same project SQLite stores only the latest pending returned
window (maximum 10 MiB), separately from generic session JSON. It is atomically
saved with its usage/cost receipt, survives resume, and is deleted when a new
provider response ID successfully replaces it. This storage is local access-
restricted SQLite, not an application-level encrypted store; it must never be
exported as knowledge, telemetry, or model reasoning logs.

Automatic pre-turn compaction includes usage/cost in totals and can checkpoint
its output before the subsequent model call. A failed continuation leaves the
saved compacted window available for retry. Providers lacking declared native
compaction fail closed for the manual command. The local context-item truncation
module is unchanged.

OpenAI normal requests use server-side `context_management` when the model
explicitly declares compaction and a canonical policy threshold. The same
`autoCompact: false` option disables both automatic paths. Response-ID chaining
sends only new input; standalone compaction clears the old ID and uses the exact
returned window. Server-side usage is accounted from the normal response.

## Agent turn results and continuation

Use the smallest result surface required by your application. AgentSam uses its
own existing provider-neutral field names; the following equivalents are
conceptual rather than a promise of identical OpenAI SDK APIs.

| Application need | Existing AgentSam authority |
| --- | --- |
| Completed answer (`finalOutput` concept) | `runAgentSamTurn().output_text` |
| Provider-managed chaining (`lastResponseId` concept) | `result.continuation.previous_response_id` and `result.provider_state`; pass the latter as `previousProviderState` with only new input |
| Local history | Application-owned messages or the existing ProjectSession; the turn runner does not return a general replay-ready `history` list |
| Specialist ownership (`lastAgent` concept) | Explicit orchestrator ownership; child-agent adapters are bounded tools, not an implicit handoff of future turns |
| Pending approvals / resumable state | The host's existing approval queue and run/resume authority (`agentsam.run.v1`, `AgentApprovalV1`); pending approval errors propagate out of the turn runner |
| Trace-level evidence | `tool_receipts`, ordered `hook_receipts` when hooks are enabled, streamed events, `run_budget`, and usage/cost snapshots |

For a provider-backed next turn, do not replay the full old transcript and also
pass a previous-response ID. Choose one continuation strategy. Never store raw
provider state in generic telemetry; follow the
[storage contract](STORAGE.md). The local runner does not yet expose a
cross-provider serializable interruption snapshot or a universal handoff
result. Do not manufacture those fields, treat pending review as a completed
answer, or resume a side-effecting tool by blindly replaying its call.

### Regressions and repeatable grading

`agentsam eval replay --json` executes the real local turn runner and hook
adapters with a scripted provider and immutable synthetic inventory records.
The fixture lives in `src/eval/fixtures/agent-replay.json` and is hashed in each
report. A comparison requires the same case set, fixture digest, and expected
checks. Stable check names expose the exact changed stage instead of grading
only final text. Existing `eval context` remains a context-budget evaluation;
`eval live` remains live-run telemetry.

The seven cases cover saved lookup and call-ID correlation, next-turn response-ID
reuse, pending approval (without automatic retries), strict zero and one-retry
limits, non-recoverable error handling, subagent stop lifecycle, and protection of
host-owned provider request fields. Extend the fixture plus scenario executor
when adding another workflow. For cross-language lifecycle assertions, the JS
and Rust hooks tests read the same `runtime-conformance.json` records under the
Rust crate's tests/fixtures directory.

These tests prove deterministic execution behavior, not live provider responses,
durable approval resumption, actual specialist transfers, or model quality.
Use authorized live integration tests for those claims.

Sources checked during implementation:
- https://developers.openai.com/api/docs/guides/function-calling
- https://ai.google.dev/api/generate-content#FunctionDeclaration
- https://developers.openai.com/api/docs/guides/compaction
- https://developers.openai.com/api/reference/python/resources/beta/subresources/responses/methods/compact
