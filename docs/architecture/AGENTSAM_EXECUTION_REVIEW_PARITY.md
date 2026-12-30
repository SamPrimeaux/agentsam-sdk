# AgentSam execution controls: parity roadmap

This is an implementation/acceptance plan for AgentSam, not a dependency on Codex or a second authorization system.

## Current verified defect

- The account-owned policy row can still be `ask` even when the operator expects Auto. Display the authoritative saved mode and verify writes against the returned policy. A loosening change continues to require the existing account-owner step-up.
- `backend/worker/account-policy.js` distinguishes consequential plugin writes; high-risk terminal operations can therefore request approval even with Auto enabled. The label must not imply unrestricted execution.
- `backend/worker/terminal-tool-authorization.js` authorizes connection, scope, policy and exact approval and records execution. Its sanitized request preserves a command digest and length, not necessarily command text.
- The existing ACP approval queue and account-scoped API are the decision/audit authority. Do not duplicate tables, grants, or runtime policy stores. Public plugin availability is not the same as installation or permission.

## Target behavior

Separate execution boundaries from review and identity. All surfaces (web, CLI, desktop, SDK, agentsamd) consume the same effective authority and policy decision. AgentSam owns its own implementation.

| Plane | Responsibility |
| --- | --- |
| Identity / grants | `accounts.id`, memberships, scoped installation and machine/session authority |
| Executor boundary | Enforce declared writable roots, network egress, process limits, lane and machine identity in the actual executor, including child processes |
| Command rules | Match structured argv, apply most restrictive effective rule, fail closed on unsupported shell constructs |
| Review policy | Within-boundary actions run without approval; eligible escalations route to human or independent reviewer; explicit denies always block |
| Decision receipt | Exact action hash, run/lane/target, reason, actor, expiry and decision; approved is not executed |
| UI | One account-owned preference, pending/decision history, readable request, explicit limitations, exact action approval |

## Delivery sequence

1. **Truthful UI** (this PR): use structured sanitized input and status rather than raw JSON, pending/history tabs, exact-row human decisions and existing passkey. Missing command text is explicit. No policy change.
2. **Enforce boundaries before reducing prompts:** audit local/remote/sandbox lane and child-process enforcement. Establish typed canonical permission profile contract, account-owned grants, managed restrictions, and effective-policy evidence. Never claim a writable root or network restriction is enforceable until the selected runtime proves it.
3. **Rules engine:** use a constrained data-only format with tests for exact argv prefixes, alternatives, deterministic precedence (deny > review > allow), trusted configuration layers, and compound commands. No broad shell/interpreter allow rules; no execution of rule file content. Unknown or complex input must not inherit a narrow allow. An explicit deny cannot be overridden by a reviewer.
4. **Independent review:** introduce a distinct narrowly delegated review principal, never the requesting agent or its API key. Review only eligible escalations against the exact immutable action and existing granted bounds. Use existing approval queue/receipts where possible; do not waive human/passkey decisions on sensitive actions. Denial, failure, timeout and policy change fail closed; a retry is bound to the same action or reviewed again.
5. **Structured request presentation:** generate safe action-specific summaries/targets and a credential-safe command preview at the source; never persist raw secret-bearing shell strings in public UI or logs. Keep exact request fingerprint for verification. Add timeline status and decision actor from canonical receipts, including auto-review outcomes only when actually implemented.
6. **Prove parity:** same tests against CLI/web/desktop/SDK/agentsamd, with local, remote, sandbox fixtures. Verify routine in-boundary actions require zero manual prompts; scope mismatch, path escape, prohibited network, compound destructive commands, revoked grant, changed action, replay and expired review are denied or escalated as appropriate. Record evidence and measured review volume. Test real passkey cancellation, refusal, approval, resume, failure and expired histories on desktop/mobile.

## Non-goals

No blanket terminal allow, no hidden bypass of owner authentication, no duplicate OAuth broker, no fabricated reviewer, no silent expansion of a Cloudflare or AgentSam grant. A reviewer is separate from the execution agent; it does not replace OS isolation. High-level functional parity is the goal, not a copy of another product's interface.

The rules engine, enforcement audit, independent reviewer, and cross-surface acceptance suite are **future work**, not shipped by this UI change.


## Execution policy persistence and enforcement evidence (2026-12-30)

- Settings now sends only edited fields, distinguishes the server's saved approval mode from draft edits, and requires the mutation response and authoritative readback to agree before reporting success.
- The existing account policy version now guards the write after policy/step-up evaluation. A competing revision returns HTTP 409 instead of silently overwriting the policy. Missing rows are initialized through the existing account policy authority, not displayed as synthetic preferences.
- Both account-policy fixture suites use the current agent profile table shape rather than a parallel obsolete profile model. Tests exercise account separation, persisted partial updates, real step-up and conflicting revisions.
- Native enforcement is **not** proven by policy metadata: the Go daemon's \`runtime/internal/execapi/exec.go\` resolves a host command and uses \`exec.CommandContext\`, optional cwd and merged environment. This path does not itself impose writable-root or network restrictions on the command or descendants. Neither a cwd nor an OAuth scope proves filesystem/network isolation. Do not remove consequential terminal review based on the UI mode or purported workspace profile.
- Independent auto-review, structured command rules bound to a verified executor, safe source command presentation, end-to-end runtime isolation evidence, and actual deployed desktop/mobile acceptance remain open. No new approval or credential store and no blanket allow were added.
