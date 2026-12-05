# Machine filesystem and PTY authority

\`agentsamd\` is the machine-level authority for ordinary filesystem and process access. It runs as the signed-in OS user and does not require a project, workspace, Git worktree, or registered root before starting a shell or reading a path.

## Machine runtime

| Capability | Behavior |
|---|---|
| **Binding** | Loopback by default (\`127.0.0.1:18765\`); remote access uses authenticated relay/SSH transports. |
| **Identity** | Machine pairing token stored in \`~/.agentsam/agentsamd.token\` (owner-only permissions). |
| **Filesystem** | Authenticated \`/v1/fs/*\` endpoints operate on ordinary OS paths using the daemon user's permissions. |
| **PTY** | Daemon-owned persistent sessions; WebSocket detach does not terminate the shell. |
| **Git** | Authenticated \`/v1/git/*\` status and diff operations in an explicitly selected directory. |
| **CORS** | Browser access is limited to approved AgentSam origins; native clients use the machine token. |
| **Path safety** | Filesystem operations reject traversal and symlink escapes. They do not impose a global project root. |

## Workspace-scoped consumers

A consumer may choose to present a project-scoped view. That policy belongs to the consumer, not to agentsamd.

For example, the read-only MCP workspace surface:
- Requires an active account workspace membership and paired terminal connection.
- Rechecks account policy, tool allowlist and device pairing on every call.
- Rejects protected paths, hidden credential directories and symlink traversal for that MCP surface.
- Delegates actual list/read/stat operations to agentsamd.
- Does not restrict normal terminals or other machine-level filesystem clients.

## IDE integration

Filesystem projects persist an optional initial directory and machine connection:

- \`workspaceRoot\` — selected directory for the IDE view.
- \`runtimeBaseUrl\` — agentsamd transport endpoint.
- \`runtimeCapability\` — legacy field name for the paired machine token.

The IDE's selected directory is a convenience for explorer/editor context. It is not a daemon authorization boundary. A terminal can start in the home directory or any other path the OS user can access, regardless of whether a project is open.

## Provider integrations

GitHub, Google Drive, Cloudflare and container-provider credentials remain owned by the AgentSam plugin lifecycle. The daemon does not own OAuth or account connections. Provider-backed files and container runtimes are accessed through the existing plugin installations and \`agentsam_tools\` execution contracts.
