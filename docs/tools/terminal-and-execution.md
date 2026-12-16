# Terminal & Execution

Tools for executing commands on an explicitly selected, authorized runtime. The execution lane is independent of the provider, transport and machine substrate. This is the portable contract; a specific deployment may expose only a subset of supported adapters.

| Tool | Responsibility |
| --- | --- |
| `agentsam_terminal_local` | Execute a command on the account-selected local machine. A remote MCP client can reach that machine through its authorized connection; "local" does not mean the MCP server's filesystem. |
| `agentsam_terminal_remote` | Execute a command on the account-selected remote runtime. A cloud VM is one possible target, not the default provider. |
| `agentsam_terminal_sandbox` | Execute in a selected isolated environment. Do not substitute an ordinary local or remote runtime. |
| `agentsam_container_exec` | Execute an operation in an explicitly selected container, independently of agent profile creation. |
| `agentsam_code_interpreter` | Execute supported Python analysis and transformation operations in its configured execution environment. |
| `codemode` | Orchestrate registered, authorized tools through the configured isolated Code Mode executor. |

## Selection and authorization

- Local, remote and sandbox describe execution lanes, not fixed hosts, vendors or protocols.
- Terminal lane tools use the account-selected default for their lane when `connection_id` is omitted. An explicit `connection_id` must either reach that exact account-owned connection using its registered adapter or fail clearly.
- The hosted RC implementation permits an agentsamd host/workstation for the local lane. Remote and sandbox lanes may also use a provider-native runtime when its registered `runtime.exec` capability and substrate satisfy the RC target policy. Unsupported targets never fall through to another machine, lane or provider.
- Filesystem tools require an explicit connection and the agentsamd filesystem contract; they do not inherit the terminal lane's provider-native allowance.
- Machine pairing, connection management, credential rotation/revocation, removal and tunnel configuration require the separately consented `terminal.manage` scope.
- Runtime selection, transport, capability grants and approval policy remain separate. No cross-lane fallback is permitted.
- A successful connection or health probe is not proof of command execution. Return the actual resolved connection and execution receipt.
- ExecOS, agentsamd and other supported adapters are interchangeable only where explicitly configured and authorized; adapter support varies by product.
- A device tunnel is one supported transport, not a requirement for all local executions.
- Tool availability and argument schemas are provided by the selected host's authorized catalog. The lane descriptions above do not grant permission or certify the deployed implementation.

See [AgentSam Remote Control](../agentsam-remote-control/README.md) for the device-side setup and current deployment limitations.

## Hosted AgentSam Remote Control catalog

The hosted RC MCP surface mirrors the account-owned 17-tool registry, plus the callable `rc.terminal.run` compatibility name for older clients. The compatibility call requires an explicit connection and the same `terminal.execute` scope; it delegates to the existing registered lane tool without another policy or execution record:

- **Machine lifecycle and discovery (7):** list, pair, update, rotate credentials, revoke credentials, remove, configure tunnel.
- **Filesystem (6):** list directory, read, write, edit, create directory, move/rename.
- **Terminal execution (3):** local, remote and sandbox lanes.
- **Output retrieval (1):** bounded, account-scoped stdout/stderr retrieval.

The health check is green only when the authenticated MCP catalog matches all 18 public names (17 canonical registry tools plus the terminal compatibility name), the OAuth grant contains every scope required by that catalog, and a safe read-only machine-list probe succeeds. It does not execute write tools as a health check. Terminal output remains encrypted and account-scoped under the configured retention policy.
