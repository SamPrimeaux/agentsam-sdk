# AgentSam CLI experience contract — December 2026

The CLI is the product surface; adapters do not create a second agent runtime.
The command catalog is the human/machine discovery authority. Existing flat
commands and slash aliases remain compatible; grouped commands are the preferred
navigation. Help and status are reads, never implicit setup or authorization.

## Navigation

- `agentsam`: interactive cockpit; official AS mark, keyboard-selected actions.
- `agentsam help --group agent`, `agentsam help --search session`, `agentsam help --all`.
- `agentsam session list` / `agentsam session resume <id>`: coding conversations.
- `agentsam terminal list` / `agentsam terminal attach <id>`: terminal PTYs.
- `agentsam run`: execution runs, not conversation history.
- `agentsam rc`: TTY Remote menu using the official supplied Remote artwork; explicit
  selection before connecting or starting. Non-TTY and JSON preserve inventory.
- `agentsam remote`: existing remote runtime lifecycle.
- `agentsam open [directory]`: existing Local Studio desktop handoff.
- `agentsam mcp`: grouped connection, discover, tools, factory, client,
  permissions, diagnostics. Large catalogs are opt-in, not startup output.

Human output adapts to terminal size and color capability; pipes and --json retain
machine-readable contracts. A credential, service, endpoint or capability may
only be labeled ready on observed evidence. No personal host identity is packaged.

## Protocol roles

| Surface | Role |
| --- | --- |
| MCP | Tool/server access and client integration |
| ACP v1 | IDE/client-to-coding-agent stdio JSON-RPC |
| A2A 1.0 | Agent discovery, messages and durable delegated tasks over HTTP |
| Internal agentsam.control.v1 | Existing account-scoped run/queue/approval/receipt authority |

### ACP

Configure an ACP-capable host to execute `agentsam acp serve` from the intended
workspace. stdout is JSON-RPC only. Existing account login is required. Session
creation/resumption is scoped to the same account and workspace; prompts reuse
the existing CLI executor with pending approval, never automatic write grants.
Only advertised text capabilities are supported. Client-supplied MCP servers and
additional workspace roots are not auto-authorized.

```sh
agentsam acp registry
agentsam acp registry <id> --json
agentsam acp manifest --json
agentsam acp connect --trust-agent --prompt "Review this project" -- <installed-acp-program> [args...]
agentsam acp launch <id> --trust-agent --install --prompt "Review this project"
```

Registry launch accepts exact-version npm/Python distributions; for binary
distributions verify the registry checksum and install explicitly, then connect
to the installed program. External executables are trusted local processes,
not a sandbox; inherited environment is restricted but filesystem permissions
are those of the local user.

The manifest is a candidate generated from the current package version, not
evidence of publication. Registry submissions require the official AS mark
(`packages/agentsam-brand/assets/iconography/v1/sources/agentsam-mark.svg`)
as the registry entry's icon.svg and an actually published compatible version.
Do not submit or publish from this branch.

### A2A

Run `agentsam a2a serve --port <port>` only with existing account authorization
and a separate, securely supplied `AGENTSAM_A2A_TOKEN` bearer credential (minimum
32 characters). The listener binds loopback. Do not pass the secret on argv or
reuse the account credential. Clients use `AGENTSAM_A2A_CLIENT_TOKEN`.

```sh
agentsam a2a discover <origin-or-card-url>
agentsam a2a send <endpoint> --prompt "Review this project" --async
agentsam a2a task get <endpoint> <task-id>
agentsam a2a task watch <endpoint> <task-id>
agentsam a2a task cancel <endpoint> <task-id>
agentsam a2a task list <endpoint>
```

Tasks map to existing account-scoped runs, approvals, queue and receipts;
the bearer scope cannot enumerate another bearer's tasks. History uses the
existing control-plane run store, not a new database. A hosted server must have
the additive list route deployed before historical enumeration is available.
No public listener, external model call or deployment is implied by discovery.

## Regression and release gates

Run `npm run test:cli`, `npm run test:terminal:mock`, `npm run test:unit` and
the existing package verification, plus the protocol, PTY, generated-art and
catalog tests. Test the actual packed CLI under an isolated HOME. Report skipped
platforms and any excluded network/paid operations. No version bump, publication
or deployment is implied by a successful local test.

## Local implementation receipt

Native Node 24 on macOS arm64: CLI 647 pass / 1 Linux-only skip; unit 418 pass;
terminal/account mock 138 pass; brand 70 pass; SDK mock integration 724 pass /
13 skips with concurrency 4; canonical CMS 28 pass. The integration runner's
existing standalone Local Studio prerequisite was linked from the declared local
package. Source boundaries and generated registry/inventory checks passed.
Independent official ACP SDK peers were exercised in both directions. The real
stdio CLI emitted only JSON-RPC and rejected an unauthenticated session under an
isolated HOME. A2A tested durable queue/approval/receipt and account-scoped HTTP
history against local SQLite and a D1-shaped fixture. Native PTY tests verified
both official marks and safe cancellation. An actual SDK tarball installed into
an isolated project and passed help, registry manifest, ACP initialize, and
branding smoke tests. No live paid provider execution or public tunnel was used.
