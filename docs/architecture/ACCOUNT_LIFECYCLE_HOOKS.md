# Account-owned lifecycle hooks

Local AgentSam shell hooks remain local first. When signed in, the shell also
consults its selected HTTPS Studio host for its account's enabled lifecycle
events. No hook configuration, webhook URLs, tokens, or account IDs are built
into the package. An unauthenticated client or account without enabled matching
hooks sends no event body.

## Transport

* GET /api/lifecycle/hooks returns the explicitly enabled event keys.
* POST /api/lifecycle/hooks accepts only event, eventId (UUID), sessionId (opaque
  bounded identifier). The server resolves account and user from the authenticated
  Studio session, checks active membership, stamps time, and scopes the
  idempotency key to the authenticated actor and event.
* Enabled events: agentsam.session_start, agentsam.session_end,
  agentsam.agent_stop. Hook configuration reload is not a session-end event.
* Local delivery is fail-open, bounded, and reports a local hook execution
  receipt if delivery fails. Event availability is cached for 30 seconds per
  authenticated host and credential; the server rechecks before dispatch.
* No prompt, model output, working-directory path, credentials, or tool args
  are sent. CLI observations do not establish machine trust, CI verdict,
  or merge authority. The route does not accept arbitrary account keys or
  machine credentials.

## Account ownership

Settings → Hooks lists the server's supported event catalog, including the
specific Cloudflare alert families and local lifecycle events. A hook may
record a receipt or start a published workflow. Local event workflows execute
as the authenticated initiating user, subject to the existing workflow
membership and action authorization checks. Inbound provider webhooks retain
their existing creator-principal execution semantics.

Existing storage is reused: agentsam_hook, agentsam_hook_invocation_claims,
agentsam_hook_execution, agentsam_workflows and agentsam_workflow_runs. The
legacy trigger column uses Notification for non-workflow hooks; the exact
event_type and match_json trigger are the dispatch authority. There is no schema
migration. The new route dispatches only exact explicitly enabled events, not
wildcards. D1's existing invocation claim deduplicates repeated event IDs.

Cloudflare inbound hooks use the existing encrypted account credential
reference and provider event ledger. Configure webhook receivers and secrets
through account settings, never public project configuration.

No automatic deployment, package publishing, CI proof, or GitHub check
completion is granted by these lifecycle events.
