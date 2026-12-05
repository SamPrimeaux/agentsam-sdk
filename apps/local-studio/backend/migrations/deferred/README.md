# Deferred migration drafts

These drafts are intentionally outside Wrangler's active migration directory.

- 1436_project_lifecycle_activity_alignment.sql: not yet paired with a reviewed, shippable project lifecycle implementation.
- 1437_provider_neutral_mail_core.sql: not safe to apply as drafted; it drops legacy email tables (including attachment, label, thread and event data) without a complete preservation/migration path.

Do not apply these drafts. Rework them into data-preserving migrations with the matching application consumers, then assign new migration numbers after the active migration ledger.
