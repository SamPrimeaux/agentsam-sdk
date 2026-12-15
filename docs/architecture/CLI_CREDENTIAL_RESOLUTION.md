# CLI credential resolution contract

Complements [AUTH_IDENTITY_CONTRACT](../AUTH_IDENTITY_CONTRACT.md), which owns
registries and environment names. This file owns the CLI question: **when
several credentials exist, which one is used, and how does the user find out?**

Implementation: `src/lib/auth.js` (`resolveAccountAuthority`),
`src/lib/account-session.js`, `src/commands/auth.js`.

## Deterministic precedence

1. `--api-key <aak_*>` explicit flag (per-command, never stored).
2. `AGENTSAM_API_KEY` env (`aak_*` user/agent CLI authentication).
3. Stored browser OAuth session (`~/.agentsam/auth/session.json`).
4. Stored Local Studio native session (host-bound `session_id`, same file).

`AGENTSAM_BRIDGE_KEY` (`brk_*`) is service-to-service authority and is **never**
accepted as CLI auth. Machine credentials (`agsc_*`) authenticate the daemon to
the account; runtime tokens authenticate local callers to the daemon. Neither
is a CLI credential. No silent substitution, no fallback across identities.

## Diagnostics

`agentsam auth status` / `agentsam auth inspect [--json]` reports, without
printing raw material:

- which source was selected (and its kind),
- whether a credential was found per source,
- expiry / refreshability of the stored session,
- the exact next action (`agentsam login`, or scope inspection).

401 responses name the selected source and kind
(`src/lib/studio-client.js`) and point at `auth inspect`, then
`api-key list`. A CLI-auth failure must never suggest rotating a machine
credential.

## Failure vocabulary

- `invalid_api_key_prefix` — env value is not an `aak_*` key.
- `browser_oauth_session_expired` / `local_studio_session_expired` — re-login.
- `browser_oauth_refresh_failed: <cause>` — refresh attempted, root cause kept.
- `machine_scope_denied` / `machine_capability_inactive` — scope problem; fix
  with minimal scopes, never wildcard grants.
