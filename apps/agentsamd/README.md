# agentsamd

Portable **machine/runtime daemon** for AgentSam (`runtime_adapter=agentsamd`, protocol `agentsam.runtime.v1`).

This is the native runtime for machine execution on the host where it runs. That host may be the user’s current workstation, a remote server, a VM, or an already-provisioned container. It is not a workspace server and does not require a project, Git worktree, Cloudflare account, Docker engine, or registered folder to start a process or terminal.

The binary reuses the Go runtime core under `apps/agentsam-go-worker/runtime`; the hosted Worker is a separate product and is not required at runtime.

## Install

```bash
# Register the machine under the signed-in AgentSam account, create its
# instance/connection records, redeem the pairing code, install the service,
# and run a real health probe:
agentsam setup runtime --profile native_host --yes

# Binary/service installation only (no account registration or pairing):
agentsam runtime install --yes
```

Binary: `~/.agentsam/bin/agentsamd`.

| Platform | Persistence |
|---|---|
| macOS | LaunchAgent `com.inneranimalmedia.agentsamd` |
| Windows | Scheduled Task `InnerAnimalMedia\agentsamd` |
| Linux | spawn + pid file |

## Run

```bash
agentsamd --listen 127.0.0.1:18765
agentsam runtime status
curl -s http://127.0.0.1:18765/health
curl -s http://127.0.0.1:18765/v1/runtime
```

Default listen: `127.0.0.1:18765` (override with `--listen` or `AGENTSAMD_LISTEN`).

Set `--target local|remote|sandbox` (or `AGENTSAMD_TARGET`) to describe the daemon's deployment placement. Omission reports `unspecified` rather than guessing; placement is not the account's execution-lane authorization or proof of remote readiness. The sandbox image sets `sandbox` by default.

`/health` reports liveness and embedded build provenance. Managed SDK and desktop builds identify the SDK distribution version and source-tree digest; sandbox builds identify the Go Worker distribution version. An unstamped development build reports `(devel)` and omits unknown build timestamps. Build-time metadata is not taken from environment overrides or the current request time. The authenticated `/v1/runtime` response includes daemon PID, parent PID and startup timestamp, while `runtime.verify` remains the separate authenticated readiness operation.

## Machine capabilities

All local operations use the operating-system permissions of the user running agentsamd. The daemon does not require a selected workspace or project.

- **Processes:** execute normal OS processes, signal them, and inspect results.
- **PTY sessions:** create independent shells, detach/re-attach, replay bounded output, resize, and explicitly close sessions. A socket disconnect does not terminate the shell.
- **Filesystem:** list, stat, read, preview, hash, create, write, patch, rename, remove, and create directories using ordinary OS paths.
- **Git:** inspect working-tree status and per-file diffs in any requested Git directory.
- **Containers:** Docker is one native machine adapter. Other container and sandbox providers are supplied by installed AgentSam plugins; Docker is not a prerequisite for container execution.
- **Machine integrations:** pairing, relay, SSH, language packs, application packages, iMessage and Docker APIs.

The filesystem API is authenticated with the machine pairing token:

```bash
TOKEN="$(cat ~/.agentsam/agentsamd.token)"
curl -H "X-Agentsamd-Token: $TOKEN" \
  "http://127.0.0.1:18765/v1/fs/list?path=$HOME&depth=2"

curl -H "X-Agentsamd-Token: $TOKEN" \
  "http://127.0.0.1:18765/v1/git/status?cwd=$HOME"
```

Relative paths default to the user's home directory. Absolute paths work normally. The IDE may choose to present a project-scoped view, but that scope is a consumer convenience and is not imposed on PTY or machine execution.

## Authority boundary

`agentsamd` **enforces** authority; it does not **own** it. Account identity, plugin installations, OAuth grants, and execution-lane authorization are owned by the hosted AgentSam control plane. The daemon's job is the machine boundary: pairing-token authentication, approval on the machine, and running operations with the OS permissions of the user it runs as, only for work the control plane has already authorized. Deployment placement (`--target`) and build provenance describe this process — they are facts, not grants, and never widen what a caller may do.

## Provider and plugin ownership

`agentsamd` owns machine execution and local OS access. It does not own OAuth, provider identities, plugin installations, or account settings.

Provider integrations use the existing AgentSam plugin system:

- `agentsam_plugins` defines providers and capabilities.
- `agentsam_plugin_installations` owns account-specific installations and connections.
- `agentsam_plugin_oauth_states` and `agentsam_plugin_oauth_grants` own OAuth lifecycle and encrypted credentials.
- `agentsam_tools` defines provider operations and execution contracts.

The runtime protocol's `provider_native` adapter delegates operations to tools registered by an enabled, connected/configured plugin installation. It contains no vendor-specific Docker/Cloudflare/AWS/GCP credential implementation. AgentSam UI, IDE, agents and other consumers reuse the same plugin connection; they do not create a second OAuth flow.

## Remote and sandbox execution

The same runtime protocol supports local, remote and sandbox execution lanes. Remote transports carry calls to a running agentsamd; sandbox/container providers are selected through plugin-backed runtime connections.

**Outbound relay (`direct_wss`)** — for machines behind NAT or a firewall. agentsamd dials out; nothing listens publicly.

```bash
agentsamd --relay-url wss://<relay>/connect
curl -H "X-Agentsamd-Token: $(cat ~/.agentsam/agentsamd.token)" \
  http://127.0.0.1:18765/v1/relay/status
```

Reconnects with jittered backoff, replaces half-open sockets via ping/pong, and stops in state `auth_failed` when the relay rejects the credential. Execution and PTY streams use the same local daemon handlers. Pairing approval remains on the machine.

**SSH (`ssh`)** — for servers you can already reach with SSH.

```bash
agentsamd tunnel --target user@server [--local 127.0.0.1:28765] [--remote 127.0.0.1:18765]
```

Uses the system SSH client, including `~/.ssh/config`, agents and ProxyJump.

## Implementations

One daemon protocol (`agentsam.runtime.v1`), three implementations. Each
reports only the capabilities it actually serves:

| Implementation | Source | Serves |
|---|---|---|
| Go | `apps/agentsam-go-worker/runtime/cmd/agentsamd` | exec, PTY sessions, filesystem, git, containers, iMessage |
| Rust | `native/agentsam-machine` (`daemon-serve`) | exec, supervised process, PTY sessions |
| Python | `python/agentsam_sdk/runtime/pty_daemon.py` | exec, PTY sessions |

All three share the pairing-token file/header and the canonical PTY
session surface in `protocol/runtime/pty-sessions.conformance.v1.json`.
The account record of a session is the `terminal_sessions` row the Worker
writes after the daemon accepts create — no daemon writes that table or
keeps a parallel session store.

## Verification

```bash
cd apps/agentsam-go-worker/runtime
go test ./internal/fsapi ./internal/gitapi ./internal/execapi ./cmd/agentsamd

# Cross-language PTY spine: boots each real daemon and drives it through
# the Worker terminal-sessions lifecycle into terminal_sessions.
npm run test:conformance:pty
```

<!-- agentsam:trademark-notice -->
> Independent project. Not affiliated with, endorsed by, or sponsored by Cloudflare, Inc. or by any other company whose products are named here. Cloudflare is a registered trademark of Cloudflare, Inc. Other names are trademarks of their respective owners. See [TRADEMARKS](https://github.com/SamPrimeaux/agentsam-sdk/blob/main/TRADEMARKS.md).
