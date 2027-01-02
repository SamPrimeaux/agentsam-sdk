# AgentSam Runtime Protocol

> Standing law: **`agentsam.runtime.v1` is the portable execution contract. `agentsamd` and ExecOS are supported runtime implementations/adapters; neither is a transport.**

## Architectural law

**`agentsam.runtime.v1` is the execution authority. `agentsamd` is the stock portable machine daemon for independent installs; ExecOS is a proven managed/platform runtime and dispatcher used by InnerAnimalMedia. Runtime implementations sit behind the same connection/protocol model, and transports stay separate from them.**

Physical D1 tables stay `terminal_*` for this generation. Domain nouns in code are `RuntimeInstance`, `RuntimeConnection`, `RuntimeAdapter`, `RuntimeCapabilities`.

| Noun | Role |
|---|---|
| **agentsamd** | Lives with execution: exec, PTY, fs, processes, git, tools, capabilities, attach |
| **Native helper** (this sprint) | Privileged companion under unprivileged Go: keychain, mounts, devices |
| **ExecOS / EXECOS Worker** (`env.EXECOS` / `EXECOS_IAM`) | Supported managed/platform runtime + cloud→machine dispatch used by InnerAnimalMedia. Historical rows may use `runtime_adapter=execos_legacy`; that compatibility id does **not** imply a retirement decision. |
| **PTY_SERVICE** | VPC/PTY health lane — not the daemon |
| **agentsam-go-worker** | Optional hosted Go service (same Go core). **Not** the Studio control plane |
| **Local Studio Worker** | Stock app host: auth, D1 SSOT, bindings, runtime APIs |

### Four permanent concepts (never conflate)

```text
INSTANCE   what computer/execution environment is this?
ADAPTER    what speaks agentsam.runtime.v1 there?
TRANSPORT  how do we reach that adapter?
AUTH       how is this connection authenticated?
```

Examples:

| | Native Mac host | GCP VM | CF Sandbox |
|---|---|---|---|
| provider | local | google_cloud | cloudflare |
| substrate | host | vm | sandbox |
| lifecycle | persistent | persistent | ephemeral |
| provider_product | native_host | compute_engine | sandbox |
| protocol | agentsam.runtime.v1 | same | same |
| runtime_adapter | agentsamd or ExecOS | agentsamd or ExecOS | cloudflare_sandbox |
| transport | loopback_http | cloudflare_tunnel / vpc_service | service_binding |
| auth_mode | connection_token | connection_token / platform_bridge | service_binding |

**Local is not synonymous with Docker.** The native host running `agentsamd` is the default local runtime and works without a container engine. Docker is an optional `provider_product=docker` / `runtime_adapter=docker_engine` target. Local VMs and other supported environments register with their own substrate and product; neither `kind=vm` nor `kind=sandbox` assigns a cloud provider.

**Forbidden:** `transport IN ('execos','container')` — those were adapter/substrate smuggled into transport.

### ExecOS support status

ExecOS is **supported working machinery**, not presumed deprecated. Current InnerAnimalMedia production/runtime paths still use it for governed dispatch, enrolled-device execution, bridge authentication, terminal/session routing, and `user_hosted_tunnel` flows.

`execos_legacy` exists because earlier rows encoded `execos` as a transport and needed a compatibility mapping into the newer four-axis model. The word `legacy` in that identifier is migration vocabulary; it is **not** authorization to delete, disable, or silently replace ExecOS.

The portability goal is additive:

```text
agentsam.runtime.v1
        ├── agentsamd              stock portable/local runtime
        ├── ExecOS                 supported managed/platform runtime
        ├── cloudflare_sandbox     sandbox adapter
        └── future adapters
```

Where implementations overlap, converge on protocol semantics and acceptance tests. A future deprecation is a separate, evidence-backed product decision.

---

## Runtime Registry (D1 spine — preserve)

```text
ACCOUNT
│
├── agentsam_api_credentials     AAK / BRK
├── cloud_provider_connections   optional provisioning authority (widen providers)
│
└── terminal_instances           WHAT EXISTS
       ├── provider, substrate, provider_product, lifecycle
       ├── platform / arch / capabilities_json
       ▼
    terminal_connections         HOW AGENTSAM TALKS TO IT
       ├── protocol = agentsam.runtime.v1
       ├── runtime_adapter = agentsamd | execos_legacy (ExecOS compatibility id) | …
       ├── transport = loopback_http | direct_https | direct_wss | ssh | cloudflare_tunnel | vpc_service | …
       ├── auth_mode
       ├── terminal_connection_credentials
       ├── terminal_enrollment_tokens
       ├── terminal_sessions          interactive PTY
       ├── terminal_jobs              noninteractive (runtime_run_id)
       └── terminal_port_forwards
```

**Do not** introduce parallel `runtime_instances` / `runtime_connections` tables this generation.

### Authority ladder (keep)

```text
AAK / BRK  →  enrollment token  →  connection credential  →  session attach token
```

### Rebuild now (bounded)

1. **`terminal_instances`** — drop `kind`↔provider CHECK; drop `compute_provider`; add substrate / provider_product / lifecycle / hw_model; normalize arch `x64`→`x86_64`.
2. **`terminal_connections`** — replace transport=`execos|container` with `protocol` + `runtime_adapter` + real `transport`; fold `transport_provider` into `transport`; add `endpoint_ref`; stop growing provider-specific columns (keep queried CF indexes for now, prefer `provider_metadata_json`).
3. **`terminal_jobs`** — `execos_run_id` → `runtime_run_id` (all live values null).
4. **`cloud_provider_connections`** — widen `provider`; remove policy CHECK forcing GCP `provider_connection_id`.

### Do not rebuild unless needed

`terminal_connection_credentials`, `terminal_enrollment_tokens`, `terminal_sessions` (optionally rename `auth_token_hash`→`attach_token_hash` while empty), `terminal_port_forwards`, `agentsam_api_credentials`.

---

## Installation grades (this sprint)

| Grade | What |
|---|---|
| **Full daemon** | Go `agentsamd` + enroll + LaunchAgent (macOS), systemd user service (Linux), Scheduled Task (Windows) |
| **Native helper** | Rust/Zig privileged helper with daemon |
| **Provider adapter** | CF Sandbox etc. (`runtime_adapter=cloudflare_sandbox`) |

```bash
agentsam setup runtime
# plan → create instance → create connection → mint enrollment → agentsamd enroll
```

---

## Protocol surface

```text
identity / capabilities / health
exec / spawn / signal / terminate
pty.create|attach|resize|detach
fs.read|write|list|watch
ports.list|expose
system.inspect
```

### Execution receipts and device status

A terminal process that exits nonzero or times out has still produced an execution receipt. Agentsamd and ExecOS adapters preserve the exit code, timeout flag, and available stdout/stderr even when the daemon describes the process as `ok: false`. A typed runtime error, non-success HTTP response, or missing exit/timeout evidence is not a completed failed-process receipt. The adapter does not retry or select another machine for an observed process failure. Terminal jobs, RC execution steps, and tool-call telemetry determine process success from that receipt, rather than from transport success alone. Delivered process outcomes carry `status` (`completed`, `failed`, or `timed_out`), `ok`, and the existing job and connection IDs; a timeout or nonzero exit remains a readable receipt, not a transport exception. Workflow actions serialize the bounded failure receipt across durable step boundaries, retain the job link for evaluation, and only continue on an explicitly authored failed-status edge. They never automatically replay a process whose outcome has already been observed.

Machine enrollment and remote reachability are separate facts. An active remote route whose probe failed outranks an inactive pairing-only route in the device status rollup; a machine with only a local pairing remains paired-local, not remotely verified. Compatibility clients that combine connection rows preserve the server's `bestConnectionId` and `deviceStatus` instead of re-ranking the device using the narrower route available for a connection check.

The RC machine list returns one `machines[]` entry per account-owned instance, with every registered route under `connections[]`. The top-level primary-route aliases (including `connectionId`) remain for existing single-route consumers; callers enumerating or choosing alternate routes must use `connections[]`. The primary route and the status rollup's best route are separate fields: `connectionId` is the primary projection, `bestConnectionId` identifies the authoritative status source. No route or duplicate instance is implicitly merged, removed, or authorized by discovery.

---

## Migration priority

1. Freeze vocabulary (this doc + `packages/runtime-protocol`).
2. Rebuild `terminal_instances` (local_device→host).
3. Normalize historical `transport=execos` records into **adapter + real transport** fields. Existing `runtime_adapter=execos_legacy` is a compatibility identifier for ExecOS-backed connections, not a support/deprecation state.
4. Stock independent/local installs may default to `runtime_adapter=agentsamd`; managed/platform installs may continue to use ExecOS. Both remain valid registered runtimes.
5. `execos_run_id` → protocol-neutral `runtime_run_id` where that column still encodes implementation detail.
6. Widen `cloud_provider_connections`.
7. Heartbeats fill `capabilities_json`, `provider_product`, and lifecycle facts from the selected runtime.
8. `agentsam setup runtime` writes records from GOAP plans without assuming one runtime implementation.
9. Prove overlapping ExecOS / agentsamd operations against the same `agentsam.runtime.v1` semantics instead of removing one merely because the other exists.
10. Any future narrowing or retirement of ExecOS requires an explicit product decision, inventory of production callers, proven replacement parity, migration plan, acceptance tests, and approval.

---

## Rejected

- Parallel `runtime_*` physical tables beside `terminal_*` this generation
- `transport = execos` or `container`
- kind↔provider coupling (VM=Google only, etc.)
- Soft dual-write forever
- Casting agentsam-go-worker as the EXECOS/control plane
- Stock dependence on `load-agent-env.sh`

---

## Success criteria

- User123 can install Studio → `setup runtime` → enroll the stock `agentsamd` runtime (+ native helper where needed) → attach without InnerAnimalMedia infrastructure.
- Existing InnerAnimalMedia ExecOS connections remain supported and functional while sharing protocol-neutral registry/session concepts.
- Same protocol semantics can be implemented across Mac / GCP VM / Docker / CF Container; Sandbox remains an adapter.
- Transport can change without renaming the instance or changing runtime/session semantics.
- D1 spine stays `terminal_*`; vocabulary remains instance + adapter + transport + auth.
- The historical string `execos_legacy` is treated as compatibility vocabulary only. **Do not infer support lifecycle from the identifier.**
- Duplication between ExecOS and agentsamd is resolved by shared contracts/tests and explicit routing, not by deleting proven machinery without parity.


## Native RPC transport (agentsam.runtime.rpc.v1)

The native Go `agentsamd rpc` entry defaults to JSONL stdio. The ordinary
`agentsamd` entry continues to default to the installed HTTP listener.
No new process authority, credential store, or operation vocabulary is introduced.

| Listener | Contract |
| --- | --- |
| `agentsamd rpc` / `--listen stdio://` | JSON object per line; stdout is exclusively protocol; inherited local OS process authority |
| `--listen ws://127.0.0.1:PORT` | One text message per WebSocket frame; Authorization Bearer handshake; GET /readyz and /healthz |
| `--listen unix://` or `unix:///absolute/path` | HTTP Upgrade WebSocket on owner-only socket; default path beside agentsamd.token; bearer handshake |
| `--listen off` | No local HTTP, socket, or stdio RPC listener |

The loopback restriction is deliberate: use existing encrypted SSH
forwarding or an authenticated TLS tunnel for remote access. Browser Origin
headers are rejected on RPC/health endpoints. The default socket credential
is the existing machine pairing token. Explicit capability-token file or
SHA-256 verifier, or signed HS256 bearer with private secret file, issuer,
audience and bounded clock skew, are supported. No raw secrets on argv or
in JSON messages. Revocation, rotation and expiry are checked per invocation.

The versioned wire contract is
`packages/agentsam-contracts/schemas/runtime-rpc.v1.schema.json`; the native
conformance fixture is `protocol/runtime/runtime-rpc.conformance.v1.json`.
A connection must initialize before invocation, and operations are dispatched
through the actual registry or the existing native exec handler. The client
uses the operations returned by initialize, not the broader HTTP capability
set. Optional server operation lifecycle notifications and client cancellation
share the connection. Requests may complete out of order. A full ingress queue
rejects with -32001 before admission; only that error is safe to retry
automatically. Timeouts and disconnects do not imply that an admitted mutation
did not happen. The SDK's portable `createRuntimeRpcClient` and opt-in Node
bindings `spawnRuntimeRpc` / `connectRuntimeRpc` implement this contract.

This is the Go reference transport, not a claim of Rust or Python RPC wire
parity. The pre-existing HTTP runtime adapter remains supported for all three.
