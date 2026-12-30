# Execution environments — readiness and enforcement boundary

Status: implementation of registered-target and terminal-session management; reusable environment definitions are **not implemented**.

## Existing owners

| Fact or operation | Canonical owner |
| --- | --- |
| Registered runtime, account and connection membership | `terminal_instances`, `terminal_connections`; GET `/api/machines` |
| Runtime operation and adapter capability selection | `packages/runtime-protocol`; GET `/api/work/ide/runtime/connections` |
| Exact connection execution verification | POST `/api/work/ide/runtime/operation` with `runtime.verify`; daemon's execution receipt |
| Durable terminal session history | `terminal_sessions`; GET/DELETE `/api/agent/terminal/sessions/:id` (collection GET for inventory) |
| Repository registration | Existing account-connected repository inventory through Settings snapshot; registration does not authorize checkout |
| Account restrictions | `agentsam_account_policy`, `account-policy.js`; Settings → Agents → Policy |
| Credential custody | AgentSam Vault / provider credentials; no environment-specific grant resolver exists |

`/admin/settings/agents?view=cloud` now projects those owners. No target is created from a provider catalog, no missing measurement becomes zero, and an account connection status is not an execution-verification receipt. The session inventory is explicitly limited to the most recent 100 returned records, not an observed live-process count. A close result requires specific PTY termination evidence, an authenticated owner-service close, or a specific confirmation that the session is gone. Legacy desktop and CLI local-close receipts are still accepted as reported ledger state, but never labeled independently confirmed.

## Verified gap

The existing project resource table (`migrations/d1/20261215_projects_typed_rebuild.sql`) is a link from a project to a pre-existing provider resource. It is not a reusable execution definition, revision store, workload access policy, or grant authority. Agent-profile configuration (`studio-agents-settings.js`) describes an agent, not its execution environment. Neither can be overloaded without introducing an ungoverned ownership boundary.

Current generic runtime dispatch cannot enforce requested environment-scoped network policy, Vault grants, environment revisions, or workload identity. The generic runtime operation and hosted terminal-connect boundaries both reject those requested fields and respect the existing account terminal kill switch before workload dispatch. This is **not** a firewall, and does not claim that native process network egress or secrets are isolated.

Further work requires an explicitly approved environment-definition owner/contract (account-owned identity, revision, repository bindings and lifecycle), existing-policy intersection and vault-grant authorization, adapter capability negotiation for network/process-secret restrictions, and reconciliation between environment definitions and separately provisioned runtime instances. Reuse the existing runtime protocol, project/repository authority, vault and execution ledgers; do not interpret a registry entry, agent profile or machine as an environment definition.

Until these gaps are resolved, Create environment, save a reusable configuration, and Run environment are intentionally unavailable. Runtime pairing/provider configuration and existing terminal operations remain available through Machines & Runtimes; the cloud settings view does not silently launch an unrestricted workload.

## Acceptance boundaries

- An exact connection probe may prove an execution path but not workload-specific repository or secret authorization.
- Terminal access denied by account policy prevents direct workload invocation; cleanup and read-only health checks remain possible.
- Unconfirmed stop does not rewrite an active ledger row as closed; generic HTTP 404 from a stale endpoint is not evidence of a missing PTY.
- Native client-reported close is labeled unverified independently.
- No production connection, paid runtime, credential, or active terminal was mutated by the regression tests.
