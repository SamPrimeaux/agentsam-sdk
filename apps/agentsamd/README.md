# agentsamd

Local **machine/runtime daemon** for AgentSam (`runtime_adapter=agentsamd`, protocol `agentsam.runtime.v1`).

This is **not** `agentsam-go-worker` (hosted SERVICE). The binary reuses the go-worker runtime core under `apps/agentsam-go-worker/runtime`.

## Install

```bash
agentsam setup runtime --profile my_computer --yes
# or
agentsam runtime install --yes
```

Binary: `~/.agentsam/bin/agentsamd` (`.exe` on Windows).

| Platform | Persistence |
|---|---|
| macOS | LaunchAgent `com.inneranimalmedia.agentsamd` |
| Windows | Scheduled Task `InnerAnimalMedia\agentsamd` (user logon) |
| Linux | spawn + pid file (no systemd unit in this cut) |

## Run

```bash
agentsamd --listen 127.0.0.1:18765
agentsam runtime status
curl -s http://127.0.0.1:18765/health
curl -s http://127.0.0.1:18765/v1/runtime
```

Default listen: `127.0.0.1:18765` (override with `--listen` or `AGENTSAMD_LISTEN`).

## Auth (Studio + CLI)

Product OAuth client: **`IAM_CLIENT_ID=iam_agentsam_sdk_web`** (same as Local Studio Production Worker). See `docs/plans/LOCAL-STUDIO-GRADUATION-2026-09-26.md`.

## Cloudflare + MCP

`agentsam.package.json` declares offerable CF OAuth packs (including pack `all` for the full ~315 Local Studio scopes) and MCP portal connections (`mcp-portals.read` / `mcp-portals.write` via the `agentsam` pack).

```bash
agentsam mcp list --bundles
agentsam cloudflare permissions authorize --packs agentsam
# explicit full catalog (user opt-in):
agentsam cloudflare permissions authorize --packs all
```

## Remote reach

agentsamd stays on loopback. Two transports carry `agentsam.runtime.v1` to it when you are away from the machine.

**Outbound relay (`direct_wss`)** — for machines behind NAT or a firewall. agentsamd dials out; nothing listens publicly.

```bash
agentsamd --relay-url wss://<relay>/connect   # credential is re-read from ~/.agentsam/relay.token on every dial
curl -H "X-Agentsamd-Token: $(cat ~/.agentsam/agentsamd.token)" http://127.0.0.1:18765/v1/relay/status
```

Reconnects with jittered backoff, replaces half-open sockets via ping/pong, and stops in state `auth_failed` (instead of retrying) when the relay rejects the credential. `exec` and PTY streams are proxied into the same local handlers as a local call. `/v1/pair/*` is never relayed: approving a new client always happens on the machine itself.

**SSH (`ssh`)** — for servers you can already `ssh` into that run agentsamd.

```bash
agentsamd tunnel --target user@server [--local 127.0.0.1:28765] [--remote 127.0.0.1:18765] [-- <ssh args, e.g. -p 2222 -i key>]
```

Uses your system `ssh` (so `~/.ssh/config`, agents and ProxyJump work), reports `up` only after the far agentsamd answers `/health` through the tunnel, and restarts the forward when the link dies. `BatchMode` is on: use keys or an agent, never a password prompt.

## Enroll (next)

Studio/IAM mint via `agentsam terminal enroll`; daemon consume of enrollment tokens is the next cut after health/runtime MVP.

<!-- agentsam:trademark-notice -->
> Independent project. Not affiliated with, endorsed by, or sponsored by Cloudflare, Inc. or by any other company whose products are named here. Cloudflare is a registered trademark of Cloudflare, Inc. Other names are trademarks of their respective owners. See [TRADEMARKS](https://github.com/SamPrimeaux/agentsam-sdk/blob/main/TRADEMARKS.md).
