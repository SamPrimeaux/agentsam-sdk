# Terminal session spine — one record for desktop, web, CLI and rc

Every real PTY session, wherever it starts, is recorded in the account's
`terminal_sessions` table. There is no per-surface session table and no
second identity: a session is `(account_id, connection_id, daemon_session_id)`,
the row id is `term_*`, and the originating surface (`desktop`, `web`, `cli`,
`rc`, `sandbox`) rides the existing `client_id` column as `surface:client`.
Schema is migrations 1462 + 1463 as deployed; this policy needed no new
table or column.

## Audit of PTY creation paths (2026-12-23)

| Path | Daemon mechanism | Recorded |
| --- | --- | --- |
| Desktop / in-app native terminal | Go agentsamd websocket `/v1/pty`, daemon mints `pty_*` | Yes — frontend records on `session_attached` via `POST /api/agent/terminal/sessions/record` (was: never, prod D1 had zero rows for desktop `pty_b710…`) |
| Hosted web terminal | ExecOS `/terminal/connect` | Yes — `recordHostedConnect` at connect; frontend retries via `/record` if that failed |
| Desktop remote/sandbox lane | Hosted connect (surface `desktop`/`sandbox`) | Yes — same hosted record |
| Cloudflare sandbox terminal | Sandbox worker tmux PTY | Yes — hosted record, surface `sandbox` |
| rc `rc.session.start` | Worker → runtime-protocol `terminal.sessions.create` → daemon `POST /v1/pty/sessions` | Yes — Worker writes the row at create, surface `rc` |
| rc / in-app `container.connect` | Daemon `CreateCommand` PTY | Yes — Worker records the returned session id |
| CLI `agentsam container shell` | Direct to local agentsamd `container.connect` | Yes — CLI records via the account API, surface `cli`; failure is printed, shell still usable |
| CLI `agentsam terminal sessions record <pty_id>` | Any daemon PTY the CLI knows | Yes — explicit record/reattach |
| Scratch virtual shell | No daemon, no PTY | No — not a real session, never recorded |
| `terminal.execute` jobs | `terminal_jobs` | Separate ledger by design; a job is not a session |

## Session policy (product rules)

- **Record immediately after attach.** Loopback daemons cannot be created
  from the edge, so daemon-created sessions record right after
  `session_attached` proves the id. A record failure never kills a live
  shell; the surface says the session is live but unrecorded.
- **Connection resolution never guesses.** An explicit `connection_id` must
  be owned by the account. `runtime-auto`/omitted resolves to the default
  active agentsamd connection, else the single active one; zero or several
  candidates refuse with `terminal_connection_unresolved` /
  `terminal_connection_ambiguous`.
- **Reattach is the same row.** Recording a known
  `(connection, daemon_session_id)` from any surface touches
  `last_attached_at`; it never creates a duplicate and never resurrects a
  closed/expired row.
- **Detach is not close.** Socket drop, pane unmount and app restart keep
  the shell and the row. Explicit close, shell exit (`process_exited`),
  daemon restart (`daemon_restarted`) and expiry settle the row.
- **Close axes stay separate.** Native/CLI close kills the local daemon PTY
  first, then settles the row with `daemon_closed: true`. ExecOS is only
  asked to close hosted web sessions it issued. `daemon_closed` and
  `execos.state` are reported independently, never merged into fake success.
- **Cross-surface truth.** `GET /api/agent/terminal/sessions` (browser
  session or CLI credential with `terminal.manage`) lists the same rows
  desktop wrote; CLI `agentsam terminal sessions` reads/closes them.
- **Lifetime.** Rows expire after 24h by default, matching the daemon's
  idle PTY TTL; the sweep marks them `expired`. Daemon sessions are
  in-memory: a daemon restart loses the PTY, and the next attach/sync
  settles the row as `daemon_restarted` instead of pretending it lives.
