# AgentSam Remote Control

Standalone machine pairing and remote runtime for AgentSam. This package is independently versioned; it does not depend on `@inneranimalmedia/agentsam-sdk`.

## Start

```sh
npx @inneranimalmedia/agentsam-rc@latest remote
```

The first run opens your browser for AgentSam account authorization, enrolls this machine, installs or starts `agentsamd`, and guides you through choosing a connection transport. The server issues the stable machine identity (`instanceId`) and connection identity (`connectionId`).

## Pair an existing machine

Pass the machine ID from AgentSam to attach an `agentsamd` connection to that machine.

```sh
agentsam-rc remote start --server https://studio.example.com --instance-id tinst_my_mac
```

Run setup inside each additional runtime environment with the same machine ID and a distinct `--runtime-name`, for example `--substrate container --runtime-name docker-build`. Each runtime needs its own daemon, state directory, and reachable endpoint. Run a container runtime inside the container with its own state volume. Use an AgentSam host that supports named runtime enrollment.

On your iPhone, connect your MCP client to the AgentSam RC endpoint and select the connection for the runtime you want to use.

## Lifecycle

```sh
npx @inneranimalmedia/agentsam-rc@latest remote status
npx @inneranimalmedia/agentsam-rc@latest remote doctor
npx @inneranimalmedia/agentsam-rc@latest remote stop
npx @inneranimalmedia/agentsam-rc@latest remote --logout
```

`stop` stops the runtime but keeps the pairing. `--logout` revokes this runtime's server-side credentials and removes its local machine/runtime credentials. The non-secret device identity is retained so a later pairing can reuse the same AgentSam machine record. It does not sign you out of AgentSam in other CLI tools.

## Local state

- `~/.agentsam/auth/session.json` — account OAuth session, mode `0600`; shared account identity contract, not an SDK dependency.
- `~/remote-controller/device.json` (or `$AGENTSAM_HOME/remote-controller/device.json`) — server-issued stable device identity; no secret.
- `~/.agentsam/machine.json` — revocable machine credential, mode `0600`.
- `~/.agentsam/agentsamd.token` — local daemon credential, mode `0600`.

Set `AGENTSAM_HOME` to relocate the state directory.

## Runtime requirements

Node.js 20 or newer. If an `agentsamd` binary is not already installed, the package builds its bundled Go runtime source locally and therefore requires the Go toolchain declared in `runtime/go.mod`.
