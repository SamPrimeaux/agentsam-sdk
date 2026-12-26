# AgentSam Remote Control

Standalone machine pairing and remote runtime for AgentSam. This package is independently versioned and published; it does not depend on `@inneranimalmedia/agentsam-sdk`.

## Start

```sh
npx @inneranimalmedia/agentsam-rc@latest remote
```

The first interactive run opens your selected AgentSam installation for account authorization, enrolls this machine, installs or starts `agentsamd`, and guides you through choosing a connection transport. The server issues the stable machine identity (`instanceId`) and connection identity (`connectionId`).

## Lifecycle

```sh
npx @inneranimalmedia/agentsam-rc@latest remote status
npx @inneranimalmedia/agentsam-rc@latest remote whoami
npx @inneranimalmedia/agentsam-rc@latest remote doctor
npx @inneranimalmedia/agentsam-rc@latest remote stop
npx @inneranimalmedia/agentsam-rc@latest remote --logout
```

`status` reports stored pairing as state unknown until probed; `doctor` is the verified-online check (local execution + credential + hosted inbound execution). A heartbeat never proves health. `stop` marks the device offline once (terminal_connections tunnel cleared), stops the runtime, and keeps the pairing. `--logout` revokes this machine's server-side credentials and removes its local machine/runtime credentials. The non-secret device identity is retained so a later pairing can reuse the same AgentSam machine record. It does not sign you out of AgentSam in other CLI tools.

## Local state

- `~/.agentsam/auth/session.json` — account OAuth session, mode `0600`; shared account identity implementation, not an SDK npm dependency.
- `~/.agentsam/remote-controller/device.json` — server-issued stable device identity; no secret.
- `~/.agentsam/machine.json` — revocable machine credential, mode `0600`.
- `~/.agentsam/agentsamd.token` — local daemon credential, mode `0600`.

Set `AGENTSAM_HOME` to relocate machine and runtime state. Account sessions use the shared SDK account session location.

The executable is installed in `~/.local/bin/agentsamd` on macOS/Linux (or the explicitly selected `AGENTSAM_HOME` for isolated runtimes). Legacy installations are discovered and migrated on a managed runtime start; their original executable is retained for rollback.

## Runtime requirements

Node.js 20 or newer. If an `agentsamd` binary is not already installed, the package builds its bundled Go runtime source locally and therefore requires the Go toolchain declared in the bundled `apps/agentsam-go-worker/runtime/go.mod`.

## Source and release

The prepack step assembles the CLI, identity client, runtime protocol and daemon from their canonical repository sources. No duplicated source tree is maintained here and no SDK npm release is required. The hosted installation is selected from the bundled canonical app manifest. To use your own deployment, add `--server https://your-agentsam.example.com`. Saved account sessions and device pairings take precedence over the packaged default.

## Runtime lanes

Use `--lane local` for a workstation, `--lane remote` for a remote machine, or `--lane sandbox --substrate container` (or `vm`/`sandbox`) for an existing isolated runtime. The lane is registration metadata, not an isolation mechanism. The installation must support the selected runtime lane. `--instance-id` and `--runtime-name` select an existing machine and a named runtime.

## Returning to a paired device

Interactive `remote` reuses a successfully reported HTTPS address or managed Cloudflare, ngrok or Tailscale provider. Public tunnels still require confirmation. Keep the process running for periodic reporting and retry after transient report failures. A new Cloudflare quick tunnel uses isolated configuration and reports its new address only after public daemon health succeeds; an unverified candidate leaves the prior registration unchanged. Use `remote stop` before switching, then `remote --via cloudflare`, `remote --via url --address https://machine.example.org` or `remote --local-only` to clear the preference. SSH targets are not saved. Noninteractive starts require explicit transport and consent.

## Connecting third-party MCP clients

The machine CLI uses the selected installation's account sign-in and machine credentials.
Third-party MCP OAuth is handled separately by the installation's shared Identity
authorization server. For CIMD, the server negotiates the intersection of the
client's advertised methods and supported grants; public clients use authorization
code + PKCE (and refresh where offered). The CLI never contains a third-party
client's signing key. An installation that enables CIMD signed client assertions
can additionally verify RS256 `private_key_jwt` using the client's published JWKS
and its existing durable OAuth nonce store. Consult the issuer discovery
metadata to determine the methods actually enabled on your installation.
