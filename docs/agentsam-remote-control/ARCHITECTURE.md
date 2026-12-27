# AgentSamRC architecture boundaries

## Product boundary

Consolidation Wave 01: AgentSamRC is an independent MCP plugin, not the runtime or machine administration service. Local stdio runs without SDK, daemon or account authority; it uses the launching OS user's permissions. Hosted RC is a protected MCP resource and uses the existing Identity and Runtime Protocol boundaries. Machine and container administration remain in the platform's existing management services; they are not public RC MCP tools. The RC package owns the catalog and registrar; SDK compatibility exports inject host authorization and timeout policy. The local Node OS adapter is not an alternative remote daemon.

## Canonical ownership and authorization

- Plugin definitions and tool catalog: `agentsam_plugins`, `agentsam_tools`.
- Account installations: `agentsam_plugin_installations`.
- Plugin OAuth state and grants: `agentsam_plugin_oauth_states`, `agentsam_plugin_oauth_grants`.
- Account-owned machines and runtime connections: existing terminal machine/connection registry.
- Machine heartbeat credentials and runtime tokens: separate machine credentials and account Vault references; neither is an MCP user OAuth token.

Authenticated machine-management HTTP routes must resolve the verified session principal through Local Studio's canonical `sessionAccount()` resolver before reading or mutating terminal rows. The session user ID is not a machine owner key; `terminal_instances`, `terminal_connections`, enrollment tokens and machine credentials are always scoped by `accounts.id`. Pair redemption and daemon heartbeat/report routes remain independently authenticated by their one-time enrollment code or machine credential.

Use the existing shared plugin authorization flow. Do not create an AgentSamRC OAuth issuer, another MCP server token store, or RC-specific substitutes in `user_oauth_tokens`, `mcp_workspace_tokens` or `agentsam_api_credentials`.

## Device enrollment and local pairing profiles

The server mints the account-owned device/instance ID (`tinst_…`) and a connection ID (`conn_…`). A hostname, display name, email address, or local fingerprint is descriptive metadata, never an ownership credential or sufficient proof that two records describe the same runtime. A physical computer may have independent authorized pairings for several accounts; account-scoped device identifiers must not reveal or enumerate another account's pairings.

The signed-in Machines & Runtimes UI requests an enrollment code for an exact account, instance and connection. The machine enrollment flow specifies a 15-minute expiry and displays the one-time code and enrollment command. The legacy API's explicit non-expiring enrollment compatibility is not a default for the interactive machine enrollment flow. Example (placeholder identifiers only):

```sh
agentsam remote --server https://<your-agent-host> --account <account-id> --instance-id <instance-id> --connection <connection-id> --pair-code <one-time-code>
```

The command verifies the account through the existing identity service. Redemption validates the expected account, instance and connection, consumes the code exactly once and returns the canonical identifiers. Do not log or persist the enrollment code in profile metadata. The UI must match the exact enrollment receipt before claiming success; a device name, old credential, or unrelated heartbeat is not a receipt. Reconnect an existing pairing by selecting the exact account/instance/connection without a fresh code. Issue a new code only for explicit enrollment or repair.

Machine enrollment pairing profiles are private local state under `remote-controller/profiles/` in the configured AgentSam home, keyed by verified server origin, account ID, instance ID, runtime name and connection ID. Explicit-account sign-ins also have a separate private session namespace under `remote-controller/auth/`, using the existing account-session contract. Each profile owns its pairing descriptor, machine credential, runtime token, private daemon state and loopback listen endpoint. macOS profiles use distinct launch service labels; an existing legacy runtime is not stopped or overwritten merely because a different account or machine is selected. Explicit selection is required where multiple profiles match. An existing Cloudflare tunnel route pointing at the legacy listener cannot prove reachability for a scoped profile on a different loopback port; an exact endpoint registration and authenticated probe are still required. On an account switch, authenticate the new account and select or enroll its own device, never reuse a different account's credentials. Legacy state remains usable only when the exact canonical pairing is verified in the authenticated account.

This is not a new identity authority, global device-sharing registry or a second OAuth issuer. Sharing across accounts requires separate authorized account memberships/enrollments and explicit local approval. Native runtime capability and OS-level permissions remain separate from account enrollment. Pairing profiles isolate credentials, runtime control and account authorization; they are not filesystem or OS-user sandboxes. Two profiles running as the same macOS user may have the same operating-system file access. Do not enroll an untrusted account on a personal host; use a separate OS user or isolated runtime for that boundary.


## Release coordination

The hosted enrollment UI depends on the SDK machine-lifecycle CLI supporting the account, instance, connection and one-time-code selectors. Validate the independent packed RC artifact outside the monorepo and the SDK/hosted backend/UI together before release. Merge the gated source first; publish the owner-approved coordinated versions from clean synchronized main before exposing any changed setup command. Verify both the existing legacy pairing and the new exact enrollment journey on the released app. A healthy tunnel or an issued code alone is not proof of an authenticated runtime connection.

## Machine credentials are separate from user OAuth

| Credential | Owner | Purpose | Storage |
|---|---|---|---|
| Enrollment code | Account + machine connection | One-time machine pairing | SHA-256 hash in `terminal_enrollment_tokens` |
| Machine heartbeat credential (`agsc_`) | Account + machine connection | Daemon heartbeat and tunnel reports | SHA-256 hash in `terminal_connection_credentials`; plaintext only in private `machine.json` |
| Runtime token | Account + machine connection | Authenticates Worker-to-`agentsamd` runtime calls | Encrypted account Vault secret referenced by `terminal_connections.credential_ref`; local copy in `agentsamd.token` with owner-only file permissions |
| MCP/plugin authorization | Account + plugin installation | Authorizes the client to discover/call granted plugin tools | Existing shared OAuth and plugin grant contracts |

The runtime token has the Vault purpose `terminal.runtime`. The runtime protocol resolves `credential_ref` by account and purpose, then the `agentsamd` adapter sends it only as `X-Agentsamd-Token` to the selected machine endpoint.

The daemon listens on loopback by default. Remote access requires a public HTTPS endpoint. Loopback, private-network and local-only addresses are not accepted as remote endpoints. A machine with no endpoint or no active Vault credential remains inactive for remote execution.

## Lifecycle

1. `mintMachineEnrollment` creates an inactive machine/connection shell and stores only a hash of the pairing code, with a bounded expiry for the interactive RC flow.
2. `redeemMachineEnrollment` consumes the code once, rotates the heartbeat credential, encrypts a new runtime token in Vault, links its opaque reference to the connection and records machine capabilities.
3. A loopback endpoint does not activate remote execution. A valid public HTTPS tunnel report sets the connection endpoint and enables the connection.
4. Heartbeats update the machine's last-seen state. A stopped tunnel clears the endpoint and disables the connection.
5. Explicit re-pairing issues a replacement code for the selected connection while the current credential remains valid. Successful redemption atomically commits the new credential and revokes the previous heartbeat credential and Vault reference; superseded or revoked codes cannot commit.
6. Revocation disables server-side credentials first and best-effort invalidates the local daemon token. Managed expose sessions terminate when the server rejects their heartbeat.
7. Removal deactivates the current Vault credential and deletes the account-owned machine record; dependent terminal rows cascade.

## Terminal output artifact contract

`terminal_jobs` stores job metadata and an opaque `output_artifact_ref` object key; stdout/stderr do not belong in D1 rows. The Worker writes and reads terminal output through the existing `ARTIFACTS` R2 binding, which is already mapped to the `artifacts` bucket in Wrangler. It does not query `r2_buckets` or discover the bucket at runtime. The unrequested `TERMINAL_OUTPUTS` binding and `TERMINAL_OUTPUTS_BUCKET` variable are not part of this design.

The `artifacts` bucket has public access/custom-domain delivery enabled, so terminal output must never be stored there as plaintext. The Worker derives a purpose-specific AES-256-GCM key from `VAULT_MASTER_KEY` using HKDF. AAD includes the account ID and job ID. The configured `TERMINAL_OUTPUT_STORAGE_PREFIX` is `terminal-outputs/`; the encrypted envelope is uploaded under `<prefix>v1/<account_id>/<job_id>/output.bin.enc`. Retrieval verifies the account-owned D1 row, validates the exact expected key, decrypts through the Worker and returns a bounded stdout/stderr page.

The existing bucket lifecycle rule `agentsam-terminal-outputs-3d` expires objects under `terminal-outputs/` after three days. `TERMINAL_OUTPUT_RETENTION_DAYS=3` is returned as caller-facing metadata; the R2 lifecycle rule is the actual expiry enforcement. No CORS rule is required because the Worker accesses R2 server-side and the application does not fetch terminal objects directly from the public custom domain. The derived encryption key follows the current `VAULT_MASTER_KEY`; preserve that key for the full retention window or add a versioned key ring before rotating it more frequently.

## Canonical hosted execution path

`AgentSam plugin installation/grant` -> existing MCP host and registered `agentsam_tools` entry -> existing Local Studio Worker tool runtime -> `terminal-runtime-host` -> `@inneranimalmedia/runtime-protocol` -> Vault credential resolver -> `agentsamd` adapter -> enrolled daemon.

The host must not bypass registered tool permissions, account policy, approval checks or execution receipts.

## Scale gate

R2 object writes use unique per-job keys and hold the output payload; D1 stores only bounded metadata and references. This avoids writing large terminal transcripts into D1 and avoids a shared hot object key. The implementation bounds retained output to 1 MiB per job and exposes paginated retrieval.

Before general customer rollout, validate at least 100 concurrent jobs, including D1 insert/update latency, Worker memory, R2 object writes, tunnel disconnect/retry behavior, output retrieval and lifecycle expiry. If D1 queueing becomes the bottleneck, add account-aware database sharding or a durable queue/dispatcher as a measured follow-on—not a second OAuth or plugin system.
