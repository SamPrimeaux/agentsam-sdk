# Portable control-plane schemas (tickets · memory · skills · tools · GOAP)

Apply schema families from the repo that owns them. Portable D1/ticket state and
runtime blackboard state have different baselines and must not pretend to share
one migration history.

| File | Purpose |
|------|---------|
| 0010_portable_tickets_memory.sql | Account-owned agentsam_tickets + events + agentsam_memory + outbox. account_id + repository_id NOT NULL for portable installs. |
| 0011_agentsam_skill_v2.sql | Skill identity · metrics · retrieval (3-table redesign). Legacy hosts: rename old -> agentsam_skill_legacy, backfill, verify. |
| 0012_agentsam_tools_required_seed.sql | Historical idempotent seed of required tool keys for GOAP / multitask. Its generic active/low-risk/terminal placeholder rows are not authoritative execution policy. Manifest: registry/tools/required-seed.json. |
| 0018_goap_control_plane_remaster.sql | Additive ticket/event contract remaster: structured goal spec, structured event payloads, workflow/action linkage. No new GOAP table family and no dependency on runtime workspace tables. |
| migrations/runtime/0002_goap_blackboard_v1.sql | Evolves agentsam_workspace_state after runtime/0001 with blackboard schema identity + CAS revision. |
| migrations/runtime/0005_agentsam_hooks.sql | Portable automation registry (`owner_id` + scope). Not the notification inbox. |
| migrations/runtime/0010_agentsam_notifications.sql | Portable inbox (`notifications`) + delivery queue (`notification_outbox`, account-first + optional recipient). Channels include `imessage`. |

## Required tool keys versus executable tools

The UNION ALL list in 0012 selects independent keys; adjacent rows do not imply a relationship. In particular, creating an agent profile does not require container execution. Preserve this historical migration. Before a host makes a required tool callable, reconcile its actual handler, capabilities, account scope, visibility, risk and approval policy against the canonical registry. An unresolved placeholder must not be treated as ready to execute. Audit legacy rows using the exact seed marker rather than updating all terminal handlers:

```sql
SELECT id, tool_key, handler_type, is_active, risk_level, account_id
FROM agentsam_tools
WHERE id LIKE 'ast_req_%'
  AND description = 'Required AgentSam tool seed · see registry/tools/required-seed.json';
```

Any corrective migration must preserve valid registered tools and existing references, use the owning deployment's migration sequence, and be validated against its actual schema. The manifest is planning metadata, not an authorization grant.

## Law

- NULL repository_id on portable memory/ticket/event writes = broken implementation. Resolve repo identity from agentsam inspect / snapshot before insert.
- Customer tickets and GOAP state use their D1/SQLite (or another adapter-owned store) — never IAM host ticket rows as an SDK requirement.
- Logical GOAP contracts live in @inneranimalmedia/agentsam-goap; storage tables are adapter details.
- GOAP errors use @inneranimalmedia/agentsam-errors and the shared error catalog. GOAP does not own a parallel error taxonomy.
- Cross-store GOAP mutations use an atomic MutationPort. Do not sequence ticket/blackboard/event writes independently.
- Existing workflow/execution/approval tables remain the plan/run/action/approval authorities. Do not create parallel GOAP graph tables.
- Goal focus is not execution. Creating, selecting, or activating a goal must not fabricate an agentsam_agent_run. Link a run only after the execution subsystem actually creates one.
- Portable ticket_events already has account_id + repository_id. Legacy platform event ownership is resolved through ticket_join until a host-only repair is intentionally applied.
- Portable/account-owned runtime stores may scope blackboards by repository. Shared platform stores must verify repository ownership through their repository authority (for IAM D1: code_repositories.account_id).
- agentsam_autorag stays registered for A* planning even while multi-level retrieval is incomplete.
- Skill publish uniqueness: partial unique on slash_trigger WHERE is_published = 1 is included.

## Local Studio account-owned hook convergence

`migrations/d1/0034_agentsam_hooks_account_contract.sql` is the portable D1
contract migration. Local Studio applies its host-specific mirror at
`apps/local-studio/backend/migrations/1461_agentsam_hooks_account_contract.sql`;
the latter adds only the Local Studio D1 migration-ledger entry. A cross-migration
test requires the schema and receipt projection SQL to remain identical. Both
upgrade the existing hook tables in place. It adds `account_id` as the ownership boundary and
adds `receipt_status` / `receipt_json` as the canonical portable execution
receipt projection. The historical `user_id` and `status` columns remain only
for creator/audit compatibility; Local Studio reads and dispatches by
`account_id`, and the settings API returns canonical receipt statuses.

The backfill uses the authenticated user's selected active account and an
active membership. A unique legacy `accounts.user_id` relation is accepted only
as a compatibility migration fallback. Unresolved customer hooks fail the
migration guard rather than being assigned to an arbitrary account. Unresolved
platform `system` hooks remain preserved but are not dispatched by the
account-scoped Local Studio adapter; a separate trusted platform execution
context is required for those.

Apply only after reviewing the account backfill in the target D1 database:

```sh
npx wrangler d1 execute inneranimalmedia-business --remote \
  --config apps/local-studio/backend/wrangler.jsonc \
  --file apps/local-studio/backend/migrations/1461_agentsam_hooks_account_contract.sql
```

This migration has not been applied to production as part of the code change.
