# Account-owned machine and runtime lifecycle

One account-owned machine registry (`terminal_instances` + `terminal_connections`
in D1). Local `~/.agentsam/machine.json` is a pairing cache, never a competing
registry. Implementation: `apps/local-studio/backend/worker/machine-pairing.js`,
`src/lib/machine-connection.js`, `src/commands/rc.js`,
`src/commands/runtime-connect.js`, `src/commands/remote.js`.

## Identities

- **Instance** (`tinst_*`): the physical machine. One per computer.
- **Connection** (`conn_*`): a runtime transport attached to an instance.
  `agentsamd` (current) and `execos_legacy` (superseded, do not revive) can
  coexist; health and endpoint are per-connection, never merged.

## Enrollment (no duplication)

- `rc machines create --instance-id <tinst_*>` attaches to the existing
  instance; if an `agentsamd` connection already holds active credentials it
  fails with `machine_runtime_already_paired` instead of duplicating.
- Without `--instance-id` a new instance identity is minted.
- `rc machines rotate --connection <conn_*>` issues a replacement one-time
  code for the **same** connection. The old credential stays valid until the
  new daemon redeems the code and the account-side swap commits
  (`redeemMachineEnrollment` revokes old credentials only inside the redeem
  transaction, then best-effort revokes the previous runtime token).

## Redemption

`runtime connect --server <origin> --code <code>` trades the code once for the
machine credential + local runtime token, persists `machine.json` and
`agentsamd.token` (0600), and marks the instance `ready`. A loopback endpoint
is normalized to null: pairing without a public route is `paired_only`
(local-only), never a fake endpoint.

## Tunnel and endpoint

- `remote start --via cloudflare|tailscale|ngrok|ssh|url` (or `runtime connect
  --via …`) starts or reuses a transport; the controller records whether it
  started, inherited, or was given the endpoint.
- `remote stop` clears the registered endpoint but never deletes pairing;
  `remote disconnect` is the separate explicit unpair step.
- `rc machines tunnel --connection … --provider … --url …` sets a
  customer-managed endpoint; without `--url` it clears a stopped tunnel and
  the connection returns to `pairing` / `machine_tunnel_disconnected`.

## Health vocabulary (not interchangeable)

`registered` (row exists) / `paired` (credential cached) / `running` (daemon
`/health` ok) / `reachable` (endpoint answers) / `authenticated` (credential
accepted) / `active` (account enabled) / `default` / `healthy` (last check
passed).

## Lanes

`local` executes on the paired machine via its daemon; `remote` via its
registered endpoint; `sandbox` requires an isolated substrate (container/VM).
The CLI never silently changes targets: every operation names its machine.

## Sessions and port forwards

- `terminal_sessions` rows are created only after the daemon accepts
  `POST /v1/pty/sessions` (`terminal-sessions.js`); attach tokens are
  sha256-hashed at rest and returned raw exactly once. Streaming attach
  over websocket stays local until a Worker-side proxy exists.
- `terminal_port_forwards` rows are validated records: `public`/`share`
  visibility requires an operator-supplied https URL, never a fabricated
  one; serving the URL remains the tunnel/DNS step.
- Checked-in DDL: `1462_terminal_execution_tables_backfill.sql` ports the
  live tables; `1463_terminal_sessions_daemon_link.sql` adds the daemon
  session id the base table lacks.
