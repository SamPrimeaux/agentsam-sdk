# Account-owned SDK session metadata synchronization

Status: implementation branch; production availability requires verification of the deployed Worker and SDK versions.

## Shared SQL contract

D1 migration 1377 defines the canonical `agentsam_chat_sessions` columns and indexes.
Runtime migrations 0015 and 0017 preserve the same column names, affinities, and
defaults where applicable. The runtime retains local execution fields and nullable
account ownership for offline/guest sessions. No historical D1 data conversion
is replayed in the project database. An integration test compares the canonical
D1 definition against the applied local runtime schema to prevent drift. D1
already contains these columns and does not need a schema change.

The project database is addressed by its exact storage root; ancestor manifests
cannot redirect a selected workspace into another project's database.

## SDK API

* GET /api/sdk/sessions: account-owned metadata, filters `state` (active,
  archived, trashed, all), `kind`, `q`, `since`, `until`, `sort`, `limit`,
  `durable`, `parent`. Defaults are durable active chats, newest first. The
  response includes `account_id`, `sessions`, `until`, `next_cursor`; pass
  the returned cursor as `cursor_updated_at` and `cursor_id` with the same
  filters and fixed `until`. Ties are ordered by conversation ID.
* POST /api/sdk/sessions: existing local metadata submission; an accepted write
  gets a server timestamp to make delayed offline submissions discoverable.
  Identical replay is harmless; conflicting stale metadata returns 409 so the
  local outbox remains pending.
* GET /api/sdk/sessions/:id: metadata plus ETag; no transcript or R2 keys.
* PATCH /api/sdk/sessions/:id: title, pinned, state, projectId. Supply the
  returned ETag in If-Match. Stale versions return 412; missing version returns
  428. Project association is account-validated.
* DELETE /api/sdk/sessions/:id: conditional soft trash; never hard-delete.

The existing account resolution is used. Metadata browsing and management
require a signed-in browser/desktop/CLI account session. The existing
models.invoke API-key authority remains limited to the previously available POST
path, not expanded to history or deletion authority.

## CLI

`agentsam resume --list --hosted --json` explicitly pulls account-owned durable
chat metadata into the selected project SQLite and lists cached metadata.
`--since <unix-seconds>` requests an incremental pull. Use `pull.nextSince`
only after a completed pull; the timestamp is inclusive to replay boundary
updates. If the page limit is reached or a pending local edit is encountered,
the previous watermark is retained. Offline calls can show the existing cache.
Conflicts preserve local outbox state and require reconciliation.

Remote-only rows do not acquire a local project execution state or provider
continuation; regular resume remains limited to account-owned local state.
Metadata from an archived or trashed cloud session cannot be resumed through
the normal local picker. Full cross-device transcript/continuation replication,
automatic background pull, and other domain schemas are outside this slice.
