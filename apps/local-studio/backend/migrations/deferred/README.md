# Deferred migration drafts

These drafts are intentionally outside Wrangler's active migration directory.

- 1436_project_lifecycle_activity_alignment.sql: not yet paired with a reviewed, shippable project lifecycle implementation.
- 1437_provider_neutral_mail_core.sql: unsafe as drafted; it drops legacy email tables (including attachment, label, thread and event data) without a complete preservation/migration path. **Do not apply it.**

The communications workstream has a forward-only candidate migration at
`../1472_agentsam_communications_core.sql`. It creates the canonical account-owned
mail schema, preserves the legacy message/thread/event/attachment/label records it
can map, and leaves ambiguous ownership unresolved. Its synthetic migration tests
pass, but it has **not** been applied to production. Before applying it, compare its
assumptions with the live D1 schema and reconcile source/destination row counts,
foreign keys, address collisions and unresolved ownership.

Do not move 1437 into the active migration directory or edit it into a production
migration. Keep it deferred as historical unsafe draft. The new migration must be
reviewed and deployed as a new migration after production preflight.
