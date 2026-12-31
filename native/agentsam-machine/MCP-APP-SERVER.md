# AgentSam native MCP and app server

Status: **prototype / not integrated**. These crates share the existing agentsam-machine Cargo workspace and lockfile.
They are separate, unpublished crates; the default members remain core and cli.
This does not change the existing application, daemon, authorization issuer,
or SDK release.

- agentsam-rmcp-client: upstream RMCP 3.17.1, bounded public HTTP discovery,
  exact trusted-resource predicate and injected credential store selection.
- agentsam-mcp: read-only status view of existing agentsam.mcp.authority.v1
  configuration files. No new persistence. Presence does not imply readiness.
- agentsam-app-server: experimental local JSON-RPC stdio process with
  mcpServerStatus/list and config/mcpServer/reload (fresh read). No networking,
  login, dynamic registration, tool invocation, account read, or execution
  authorization is offered by this app server yet.

Run from native/agentsam-machine:

    cargo test --workspace --locked
    cargo clippy --workspace --all-targets --locked -- -D warnings
    cargo build -p agentsam-app-server --locked

Run the experimental binary only with a host-selected directory:

    printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"mcpServerStatus/list"}' |
      target/debug/agentsam-app-server --mcp-dir "$HOME/.agentsam/mcp"

Do not expose the binary directly on a network. The current caller supplies a
directory and is responsible for local host access. All connection records
are unverified. The public discovery library is independently tested through
a loopback Streamable HTTP fixture, not connected to app-server or production.

## Required integration cutover

1. Connect the existing Identity/Vault credential ports (account, actor,
   issuer, client, resource, scopes) to the Rust client. Implement PKCE,
   discovery, CIMD/DCR/pre-registered clients and refresh; test rotation,
   replay, scoped consent and backend failures. The store-selection primitive
   is not an OS keyring/file implementation and has no token persistence.
2. Use RMCP authenticated transport and existing runtime-protocol authority
   for permitted connections, operation execution, and cancellation. Deny
   redirects and never send platform authentication to an untrusted resource.
3. Drive OAuth start/completion through the app server, including correlated
   login IDs and redacted errors. Switch the existing CLI/desktop/web adapters
   to the same verified implementation; do not advertise missing methods.
4. Add the host-owned agentsam_apps service to the existing Studio Worker
   routing at /backend-api/ps/mcp, backed by existing account membership,
   capability registry, grants, dispatcher and policy. The URL belongs in the
   consuming host configuration, not the generic client. Do not deploy a
   second issuer or capability registry.
5. Ship the native binary through the existing packaging lifecycle; verify
   real authorized connection, refresh, disconnect, and operation receipts.
   Only then retire the IAM-specific compatibility adapter.
