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
- A connection ID identifies a concrete account-authorized connection. An explicit selection must either reach that connection using its registered adapter or fail clearly.
- Runtime selection, transport, capability grants and approval policy remain separate. No cross-lane fallback is permitted.
- A successful connection or health probe is not proof of command execution. Return the actual resolved connection and execution receipt.
- ExecOS, agentsamd and other supported adapters are interchangeable only where explicitly configured and authorized; adapter support varies by product.
- A device tunnel is one supported transport, not a requirement for all local executions.
- Tool availability and argument schemas are provided by the selected host's authorized catalog. The lane descriptions above do not grant permission or certify the deployed implementation.

See [AgentSam Remote Control](../agentsam-remote-control/README.md) for the device-side setup and current deployment limitations.
