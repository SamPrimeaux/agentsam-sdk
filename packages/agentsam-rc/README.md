# AgentSam Remote Control

AgentSam RC is a standalone **MCP plugin**, not the AgentSam machine daemon or a credential manager. Install it independently with Node.js 20 or newer; it does not require the AgentSam SDK, Go or agentsamd. Its local MCP implementation uses Node's OS facilities and the maintained node-pty native module for pseudoterminals.

## Local MCP (no account sign-in)

Configure a trusted local MCP client to launch the package over **stdio**:

    {
      "mcpServers": {
        "agentsam-rc": {
          "command": "npx",
          "args": ["-y", "@inneranimalmedia/agentsam-rc@latest", "mcp"]
        }
      }
    }

The default command is also the local stdio server. The --cwd DIRECTORY option selects the default terminal directory. Use rc.machines.list to discover the process-local connection ID (local) and select it when a file, session or process tool requires a connection.

Local MCP executes with the operating-system permissions of the user who launches it. It is not an operating-system sandbox: a trusted local client can run shell commands and access the same files that this user can. Relative filesystem paths are relative to the home directory; process working directories default to the launch directory. Do not expose stdio through an unauthenticated network service. Filesystem writes refuse unexpected replacements, edits require a unique match, and the search worker has a bounded deadline. Terminal job output and persistent PTY session buffers are limited to 1 MiB per stream and held only in the MCP process. Sessions survive calls, not the shutdown of the MCP process.

The package uses @lydell/node-pty 1.1.0, a distribution of node-pty with per-platform prebuilt native packages and no install scripts. Its platform packages must be available on the target machine; unsupported architectures cannot provide PTY sessions. No Go toolchain or AgentSam daemon is bundled or installed. macOS ARM64 is the tested target for this release.

## Remote MCP

Connect a capable MCP client directly to the chosen AgentSam installation's published MCP resource and authorize through its existing OAuth issuer. Grant only required scopes (terminal.read, file.read; file.write and terminal.execute explicitly for mutating operations).

For a stdio-only client, RC also provides an authenticated proxy:

    agentsam-rc remote --resource https://your-authorized-host.example/mcp --token-file /private/path/rc-access-token

Use an access token already obtained for that exact resource from its OAuth issuer. Store the token file with mode 0600 on POSIX; do not pass tokens as process arguments. The proxy refuses cross-origin redirects, does not mint or refresh credentials, and does not keep a second token registry. The remote installation validates every request, owns token revocation and refresh, and enforces account-scoped connection selection, approval policies and execution receipts. If the grant expires or is revoked, renew it through the issuer and restart the proxy. Ambiguous failed tool writes are never automatically replayed. HTTP is allowed only for loopback development/testing.

## Ownership boundary

- RC: MCP tool catalog, schema/transport adaptation, local connection operations and remote MCP forwarding.
- AgentSam Identity: sign-in, OAuth client/resource grants, account/service credential lifecycle and revocation.
- Runtime Protocol / agentsamd: machine enrollment, managed connections, runtime selection, tunnel lifecycle, remote jobs, container and sandbox provisioning.
- AgentSam Studio / SDK: account-scoped configuration and management surfaces.

The old agentsam-rc remote setup command bundled SDK and Go daemon machinery. That lifecycle belongs to AgentSam SDK/Studio (agentsam remote); the RC artifact no longer performs it. Machine and container administration tools are not exposed by the RC MCP catalog. The SDK retains its compatibility exports for the hosted RC composition, which injects trusted authorization and runtime execution.

## Verify

    npm test

Tests exercise actual local MCP stdio, filesystem, terminal output, native interactive PTY sessions, process listing, default-deny connection selection, and the authenticated remote proxy with a controlled MCP host. The SDK's machine lifecycle and hosted OAuth tests remain under its own test suite.

### Superbash (POSIX script composition)

`sam.superbash` accepts an explicit `connection_id`, absolute `cwd`, inline `script`, optional `timeout_ms`, and optional `approval_id` for the same pending action. It composes installed executables (Bash, Git, jq, Python, Node, Rust, Go, Swift, etc.) in one authorized request. The script runs with profile-free Bash, `-e` and `pipefail`, a restricted inherited environment, and the canonical terminal job/output path. The hosted registry key is `agentsam.sam.superbash`; it uses the existing `terminal.execute` capability. The response includes `script_sha256`, `status`, `ok`, and the actual job/connection receipt. Nonzero exit or timeout is a failed result. This is trusted user-space shell access, not filesystem or network isolation. Missing Bash or a wrong target fails; no implicit fallback. The RC transport supports inline scripts bounded by the existing 20 KB encoded terminal command limit; the SDK's separately authorized immutable artifact store is unchanged.

Example MCP arguments (select the real account-owned connection and project directory first):

```json
{"connection_id":"<from rc.machines.list>","cwd":"/absolute/project","script":"git status --short; git diff --stat; command -v jq"}
```

Hosted activation: the canonical D1 entry is staged by
`1511_superbash_registry.sql` with `is_active=0`. After the compatible main
revision is deployed and the RC plugin and workflow runner are verified,
activate only that exact row through the existing registry management
path. Do not enable it on an older deployment. Existing OAuth grants use
`terminal.execute` and no new scope. The workflow template uses the exact
registered operation and always binds approval to a digest of connection,
cwd, script and effective timeout.
