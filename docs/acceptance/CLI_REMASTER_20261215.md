# CLI remaster acceptance — 2026-12-15 slice

## Architecture findings (verified, not asserted)

1. `agentsam doctor` only probed offline toolchains; platform state was
   unexamined. Fixed: unified doctor with real checks
   (`src/commands/doctor.js`; old check kept as `doctor --catalog`).
2. 401s hid the credential source, so CLI-auth failures read as machine
   failures. Fixed: source/kind attribution in `studio-client.js` plus
   `agentsam auth status|inspect` (`src/commands/auth.js`).
3. The instruction compiler failed closed at 24,780 > 24,000 chars in this
   repo (global + runtime + project). Fixed: hash dedup, per-source opt-out,
   per-source diagnostics, unknown-window budget 24k → 32k.
4. Settings page stuck on "Loading settings…" when `host.snapshot()` never
   settles (rejection had a path; a hung promise did not). Fixed: 20s
   timeout → error + Retry (`snapshotSettingsWithTimeout`).
5. RC OAuth scopes derive from live tool-capability rows, not a hardcoded
   list; consent labels mutating vs read-only. No repair needed.

## Command hierarchy (after)

- `agentsam auth status|inspect|login|logout` — one auth experience.
- `agentsam doctor [--json][--verbose][--catalog]` — one platform diagnosis.
- `agentsam runtime …|connect|status|doctor` and `agentsam remote …` unchanged
  (thin RC package `npx @inneranimalmedia/agentsam-rc remote` reuses
  `runRemote`; dist rebuilt at pack time, gitignored).
- `agentsam rc machines …` unchanged; compat aliases kept.

## Evidence this slice

- `agentsam auth status --json`: authenticated via
  `agentsam_local_studio_session`, `info@inneranimals.com`.
- `agentsam doctor --json`: flags only real faults (daemon down at the time,
  no pairing cache), recommends `runtime start`.
- `agentsam rc machines list --json`: 2 account machines; Sam iMac
  `tinst_sams_imac` with `agentsamd` conn ( pairing/unreachable/endpoint-null)
  plus untouched legacy ExecOS conn.
- `agentsam runtime start` + `remote status`: daemon healthy; pairing
  connected after `rc machines rotate` + `runtime connect` redeem (same IDs,
  no duplicate). Legacy conn untouched.
- Daemon-lane execution on Sams-iMac: `hostname` → `Sams-iMac.local`,
  `pwd` → `/` (daemon cwd, distinct from shell), `uname -s` → `Darwin`,
  `/v1/fs/list` + `/v1/fs/read` of the repo.
- Tests: `test/cli/auth-doctor.test.mjs` 4/4; settings `snapshot-timeout`
  4/4; settings package typecheck clean. One pre-existing failure:
  brand-workspace version drift (2.6.19 vs 2.6.20), unrelated files.

## Remaining blockers (not claimed done)

- Public tunnel endpoint + truly remote execution: deliberately NOT done —
  investigation first suggested execution was unwired (only
  `revokeRemoteRuntime` dials the daemon; no `/api/machines/relay` route;
  no `agentsamd` case in `plugin-registry.js`). Deeper tracing corrected
  this: the execution transport IS built — the shared
  `packages/runtime-protocol` `agentsamd` adapter dials
  `base_url + /v1/exec|fs|pty|git` with the vault-resolved runtime token
  (`client.js` resolves `credential_ref`; adapter + dispatch tests 29/29).
  The single missing link is `base_url` = a registered reachable endpoint;
  no relay route is needed for this path.
  Real-terminal runbook (blocked here only because `cloudflared` ignores
  the sandbox proxy): 1. `cloudflared tunnel create imac-agentsamd`;
  2. `cloudflared tunnel route dns imac-agentsamd
  imac-agentsamd.inneranimalmedia.com`; 3. separate config + LaunchAgent
  (existing tunnel untouched); 4. verify `/health` 200 plus 401
  `auth_required` on `/v1/exec` (proves the intended daemon serves it);
  5. `agentsam rc machines tunnel --connection conn_5ay6xlx9yyvlp3ah
  --provider cloudflare --url https://imac-agentsamd…`; 6. prove RC path
  via hosted MCP `tools/call` after backend deploy or ChatGPT approval.
  Daemon steady state re-verified: `/health` 200, pairing connected,
  `paired_only` (honest, no fake endpoint).
- Endpoint registered (by operator run): `conn_5ay6xlx9yyvlp3ah`
  `direct_https` → `https://localpty.inneranimalmedia.com`, active,
  default, health `unknown` (unprobed, honest). `agentsam remote` and npx
  RC agree on pairing from the same `machine.json`.
- Public-path execution proven 2026-12-15: authed `POST /v1/exec`
  `{hostname}` through the public URL → `Sams-iMac.local` (exit 0);
  unauthenticated → 401. Public `/v1/runtime` serves `agentsam.runtime.v1`.
  Remaining hop for full RC-path proof (server vault → token) needs the
  backend deploy or an OAuth token; no OAuth flow completable from here.
- RC_SCOPES deletion, `buildRcManifest` registry wiring, `rc.terminal.run`
  tool row, and the `src/mcp/server/rc` vs worker home decision are
  explicitly scoped to branch `fix/rc-unified-machine-execution-20261215`
  (owner note 2026-12-15) — not touched on this branch to avoid a blind
  conflicting implementation.
- Hosted `/mcp` rejects a valid scoped `aak_*` key (`401 invalid_token`)
  while repo HEAD accepts it — the deployed handler differs from
  `handleMcp` at HEAD (shape differs too: `{ok:false}` vs `{error:…}`).
  Needs deploy of current backend. Proof key `rc-mcp-proof-readonly`
  (`terminal.read` only) created, validated against `/api/machines`
  (200), then revoked (status `revoked`).
- MCP tests green: authorization-server composition + workspace policy +
  rc-product 27/27.
- ChatGPT-side invocation/approval proof and write operations.
- Commit + PR + merge + deploy after the above.
