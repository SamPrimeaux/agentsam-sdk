# AgentSam Remote Control

AgentSam Remote Control (AgentSamRC) is an installable AgentSam plugin and runtime capability. It connects the existing AgentSam plugin/MCP authorization system to machines running `agentsamd`, and to the machine/runtime connection surfaces in AgentSam Web and Desktop.

AgentSamRC is a separate product and protected MCP resource. It does not replace or depend on InnerAnimalMedia MCP. The current reference deployment hosts its MCP routes inside the existing Local Studio Worker; the standalone device package is already separate. Independent server composition from portable SDK packages is the target and must pass deployment and packaged-install acceptance tests before being advertised as available.

## Product boundary

- **Plugin catalog and installation:** `agentsam_plugins`, `agentsam_plugin_installations`, `agentsam_tools`.
- **Outbound plugin authorization:** `agentsam_plugin_oauth_states` and `agentsam_plugin_oauth_grants` are for connecting to external providers and MCP servers. Inbound RC OAuth clients, authorizations and tokens belong to the Identity authorization-server contract; the current RC legacy storage and account-key exchange are being reconciled.
- **AgentSam Web/Desktop:** machine enrollment, pairing, connection health, runtime controls and user-facing consent.
- **`agentsamd`:** customer-installed local daemon. It listens on loopback and exposes the authenticated runtime API.
- **Server host:** authenticates the caller, enforces account and capability policy, dispatches registered tools and records terminal job metadata. Local Studio is the current reference host, not an SDK package dependency. Independent deployments supply their own configuration.
- **AgentSam SDK:** runtime protocol, Vault credential resolution, capability policy and execution receipts.

The runtime is not a generic public shell. Tool availability is derived from active registered tools, capabilities, account policy and the user's granted plugin permissions.

## Start AgentSam Remote Control

The standalone `@inneranimalmedia/agentsam-rc` package bundles the canonical runtime installer without requiring a separate SDK installation or SDK release. Use the lifecycle command:

```bash
npx @inneranimalmedia/agentsam-rc@latest remote
```

The guided command signs in through the selected AgentSam installation, confirms the device and requests permission to pair, then reuses or creates its account-owned machine connection and verifies the runtime. The existing SDK setup planner remains available for developers. A self-hosted installation can be selected with `--server`. The executable is installed in `~/.local/bin/agentsamd` on macOS/Linux; private credentials remain under `~/.agentsam/`. It then asks how this machine should be reached. The current reference host provides enrollment and machine management. A compatible independently configured server can be selected through the same contract once verified; no new per-plugin Durable Object is implied.

For non-interactive use, choose the transport explicitly:

```bash
# Pair and run locally only; no outside machine can reach it.
npx -y @inneranimalmedia/agentsam-rc remote start --yes --local-only

# Start a Cloudflare quick tunnel (cloudflared must already be installed).
npx -y @inneranimalmedia/agentsam-rc remote start --yes --via cloudflare
```

Cloudflare quick tunnels create a public HTTPS endpoint. Every request still requires the machine credential, but use the public tunnel only when needed. Tailscale and SSH are available as private alternatives; `--via url --address https://…` registers a customer-managed endpoint without starting a tunnel process.

Check, diagnose and stop the controller:

```bash
npx -y @inneranimalmedia/agentsam-rc remote status
npx -y @inneranimalmedia/agentsam-rc remote doctor
npx -y @inneranimalmedia/agentsam-rc remote stop
```

`remote stop` stops a tunnel launched by `remote start`, clears its registered endpoint, and stops `agentsamd`; it preserves the machine pairing. `remote disconnect` additionally removes this computer's local pairing credential. Removing the account-owned machine record remains an explicit action under `agentsam rc machines remove`.

For lower-level control, the underlying commands remain available:

```bash
agentsam runtime install --yes
agentsam runtime start
agentsam runtime status
agentsam runtime connect
agentsam runtime disconnect
```

A compatible Go toolchain is required when the SDK must build the `agentsamd` binary from its bundled source.

## Pair and expose a machine

1. In AgentSam Web/Desktop, create a machine enrollment code in the Machines & Runtimes surface.
2. On the machine to enroll, run:

   ```bash
   agentsam runtime connect --server https://your-agentsam.example.com --code <one-time-code> --via cloudflare
   ```

3. Keep the tunnel session running while the machine is available for remote execution.
4. Confirm the machine appears as active in Machines & Runtimes.

The lower-level daemon commands are also available:

```bash
~/.agentsam/bin/agentsamd pair --server https://your-agentsam.example.com --code <one-time-code>
~/.agentsam/bin/agentsamd expose
```

The expose command requires `cloudflared` to be installed and available on `PATH`. A customer-managed tunnel can instead report its public HTTPS endpoint through the machine connection settings.

Pairing codes are one-time and expire after ten minutes. Loopback addresses are not marked as remotely reachable; a machine becomes active for remote execution only after a public HTTPS endpoint is registered.

## Terminal output storage

Terminal output is retained so a caller can retrieve output that was too long for the initial MCP response. It uses the existing `ARTIFACTS` Worker binding, which is already mapped to the `artifacts` bucket. It does not query the `r2_buckets` table, add another bucket binding, or create a separate terminal-output bucket.

Because the `artifacts` bucket is publicly served through its custom domain, terminal output is encrypted before upload:

- AES-256-GCM with a purpose-specific HKDF-derived key based on the existing `VAULT_MASTER_KEY`.
- Authenticated additional data binds each object to its account ID and terminal job ID.
- The configured object prefix is `terminal-outputs/`; objects use the account-scoped key prefix `terminal-outputs/v1/<account_id>/<job_id>/`.
- The existing `agentsam-terminal-outputs-3d` R2 lifecycle rule expires that prefix after three days.
- D1 stores the internal R2 object key in `terminal_jobs.output_artifact_ref`.
- The public artifact URL is never returned. Retrieval checks the authenticated account and job, reads through the Worker binding and decrypts before returning text.
- Keep the Vault master key stable for the three-day output retention window. A master-key rotation before expiry would make older terminal output unreadable until a versioned output-key ring is implemented.
- `agentsam_terminal_output_get` returns bounded pages of stdout or stderr. Use `next_offset` as the next call's `offset`.

### Required bucket lifecycle rule

Configure this rule on the existing `artifacts` bucket:

| Setting | Value |
|---|---|
| Rule name | `agentsam-terminal-outputs-3d` |
| Object prefix | `terminal-outputs/` |
| Action | Delete objects |
| Age | 3 days |

R2 lifecycle deletion is asynchronous; objects are typically removed within 24 hours after their expiration time. The rule applies only to terminal output objects under this prefix, not canvas, presentation, image, CAD or other artifacts.

### CORS

No CORS rule is required for terminal output. The Worker uses the R2 binding server-side, and the MCP tool returns decrypted, account-authorized output through the existing application host. Do not expose terminal output through direct browser requests to the public bucket domain and do not add wildcard CORS for this feature.

## Re-pair, revoke and remove

- **Re-pair machine** disables the existing connection and issues a new one-time pairing code. The daemon installs a fresh local runtime token and heartbeat credential when the code is redeemed.
- **Revoke access** revokes the server-side heartbeat credential, disables the connection, deactivates its Vault runtime secret and attempts to invalidate the local daemon token. If the machine is offline, server-side access is still disabled; a managed expose session stops when its next heartbeat is rejected.
- **Remove machine** revokes its credentials and removes its account-owned machine and connection records.

## Execution governance (reference host)

In the reference host, `rc.terminal.run` and `rc.fs.*` do not call the runtime client directly.

- **Registered tools.** `rc.terminal.run` resolves the registered `agentsam_terminal_<lane>` tool for the selected connection's lane. `rc.fs.*` resolve the `agentsam-rc` plugin's registry rows by `handler_config.mcp_name`. Required capabilities, account policy and grants are enforced by one shared rule.
- **Approval.** A run, write, edit, mkdir or move files a pending row in `agentsam_approval_queue` and returns `approval_required` with its id. After a human approves it, the identical request runs once; the approval is claimed atomically and cannot be replayed. A different command, cwd, path or connection needs its own approval. Reads need none.
- **Explicit target.** `cwd` is required for `rc.terminal.run` and is passed to `agentsamd` unchanged; there is no default directory. The connection must be named and belong to the account. There is no fallback to another adapter or lane.
- **Receipts.** Execution goes through the shared executor, so each call has a tool-call ledger row, and terminal runs have a `terminal_jobs` row with the job id, exit code and stored output.

A standalone deployment that injects no governor keeps the portable behaviour. The governor is host-injected (`createGovernor`), so the portable `src/mcp/server/rc` package does not depend on the reference host.

## Scale and operating model

In the current reference deployment, R2 is the object store for terminal output and D1 stores small job metadata and the object reference. Other deployments must explicitly configure supported storage adapters rather than rely on these particular resources. Every job writes to a unique object key, so concurrent jobs do not contend on a shared object name. Output is bounded to 1 MiB per job in this implementation and retrieved in 12,000-character pages (maximum 16,000).

This is a sensible first production architecture for 100+ accounts, but concurrency is not certified by unit tests. Before a broad customer rollout, run a 100-concurrent-job test covering Worker memory, D1 write latency/queueing, machine tunnel behavior, R2 upload/retrieval, retries and output expiry. D1 is single-threaded per database, so its query latency—not R2 object storage—is the part to watch most closely under burst load.


## Managed issuer security (reference host)

The issuer, not a plugin installation, owns OIDC signing keys. The hosted
adapter explicitly selects the existing `env_secrets` registry's encrypted
record lane; the keyring is sealed with an issuer/deployment/purpose-separated
AES-GCM key derived from the deployment's existing vault root. The ordinary
user/provider credential resolver must not unwrap or administer these records.
No RC-specific Worker secret or binding is needed. The configured reference
host provisions its registered issuer keyring idempotently; inactive resources
return 503 and do not advertise or issue credentials. A missing or invalid
configuration cannot fall back to legacy public OAuth. Retired public OAuth
aliases return 410.

Consent uses a purpose-separated HMAC key and durable one-time state in
the existing OAuth transaction store. No session credential is put in the
browser ticket. A ticket binds the actor, session, selected account, issuer,
resource, client and exact permissions.

Standalone deployments supply their own protected key-store adapter (read,
create-if-absent, compare-and-swap replace) or signer through the portable
`identity/oauth/issuer-keys` contract. Keep key storage deployment-owned and
independent. Rotation is an explicit trusted operation, using the expected
active key ID and retaining prior public keys. No public rotation endpoint is
introduced; operator rotation wiring must use the existing authorized
administration plane. Do not run the retired RC-specific secret provisioning
script. The private-key storage adapter and full hosted release must be
validated before resource activation.
