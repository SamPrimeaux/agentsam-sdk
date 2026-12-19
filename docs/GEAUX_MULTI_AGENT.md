# Geaux profile and multi-agent runtime

The Geaux profile is identity and skill composition. The portable
`agentsam-geaux` skill contains actual engineering instructions and references;
no prompt, profile or skill grants execution permissions. The current Settings
API still persists legacy profile execution fields; this change does not
migrate D1 or claim profile-to-skill attachment is implemented there.

Use the existing hosted Agent Control Plane for independent child runs:

```sh
agentsam run start --objective "Coordinate release review" --json
agentsam run spawn <parent_run_id> --children-json '[{"objective":"Review customer-visible release changes","role":"research"},{"objective":"Review migrations and compatibility","role":"reviewer"}]' --json
agentsam run tree <parent_run_id> --json
agentsam run watch <child_run_id> --json
agentsam run receipt <child_run_id> --json
agentsam run cancel <child_run_id> --json
```

The CLI uses the authenticated hosted control plane by default. Each child
has its own persisted run ID, queue job, events and receipt. The hosted ACP
checks existing account subagents/parallel flags, ancestry depth,
risk ceiling and approval mode at spawn, and again at approval/dispatch/launch.
The existing terminal launch approval remains in force. A multi-child request
prepares each child and returns per-child dispatch/approval or failure.
The role string is currently run metadata, not proof of resolved profile/skill
composition. The existing CLI selection for the Geaux skill is
`agentsam exec --skill geaux --prompt "…"`.

## Unfinished interoperability

The remote execution adapter does not yet enforce a hard cost cap across
model calls or aggregate child usage, so delegated launches with configured
caps are blocked instead of silently ignoring them. The current queue engine
is fan-out; serial-only child scheduling is not implemented and parallel-off
denies spawn. There is no enforced session-wide max-concurrent-child limit or
model-facing create/message/wait/interrupt harness in this change. CLI watch
observes terminal status; cancel requests interruption, not proof immediate
process termination. Existing run journal and queue remain authoritative.
Next integration must bind authenticated session creation to account policy,
resolve actual assigned skills, reuse ACP run identities/handoffs, enforce
concurrency and cost before admission and execution, and expose real harness
coordination actions with durable state. Do not introduce another scheduler,
duplicate session ledger or new execution permissions in agent profiles.
