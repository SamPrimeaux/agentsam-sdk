# AgentSam native MCP and app server

Status: **native SDK discovery and invocation integrated; full application lifecycle not release-ready**.
These crates share the existing agentsam-machine Cargo workspace and lockfile.
They are separate, unpublished crates; the default members remain core and cli.
The native app server is a host-owned stdio process, not an authorization issuer,
daemon replacement or standalone network service. The managed release must
bundle a compatible, verified executable before the native transport is selected.

- agentsam-rmcp-client: upstream RMCP 3.17.1, bounded public and explicitly resource-bound HTTP discovery and invocation,
  exact trusted-resource predicate and injected credential store selection.
- agentsam-mcp: read-only status view of existing agentsam.mcp.authority.v1
  configuration files. No new persistence. Presence does not imply readiness.
- agentsam-app-server: versioned local JSON-RPC stdio process (agentsam.app.v1)
  with initialize, mcpServerStatus/list, config/mcpServer/reload, mcp/tools/list and mcp/tools/call.
  The SDK's existing MCP discovery and explicit tool invocation select this transport when a compatible
  managed binary and an eligible exact resource-bound server are present.
  Credentials are transmitted only over the private child stdin after protocol
  negotiation; no tokens in argv, environment, errors or application status.
  Generic OAuth acquisition/refresh, application sessions, streaming runs and
  execution authorization remain outside this slice. Explicit tool execution
  uses the existing host-selected connection and receipt path; failed or
  ambiguous native calls are not dispatched again via a compatibility adapter.

Run from native/agentsam-machine:

    cargo test --workspace --locked
    cargo clippy --workspace --all-targets --locked -- -D warnings
    cargo build -p agentsam-app-server --locked

Run the experimental binary only with a host-selected directory:

    printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"mcpServerStatus/list"}' |
      target/debug/agentsam-app-server --mcp-dir "$HOME/.agentsam/mcp"

Do not expose the binary directly on a network. The current caller supplies a
directory and is responsible for local host access. Configuration records are always unverified. Native discovery is tested via SDK
→ app-server → RMCP → actual loopback Streamable HTTP, including an exact-bound
bearer. The existing SDK host remains responsible for connection selection,
resource/installation authorization, credential resolution and policy; the
Rust client does not acquire, persist or refresh credentials. Native failure
does not imply a different provider or transport should be selected.
The initialize transport advertises the newest protocol with an initialize
lifecycle (currently 2025-11-25); do not switch it to a discover-only protocol
without conformance proof.

After building the binary, exercise the actual SDK bridge:

    AGENTSAM_TEST_NATIVE_APP_SERVER="$PWD/target/debug/agentsam-app-server" \
      node --test ../../test/cli/native-app-server-mcp.test.mjs

## Required integration cutover

1. Connect the existing Identity/Vault credential ports (account, actor,
   issuer, client, resource, scopes) to the Rust client. Implement PKCE,
   discovery, CIMD/DCR/pre-registered clients and refresh; test rotation,
   replay, scoped consent and backend failures. The store-selection primitive
   is not an OS keyring/file implementation and has no token persistence.
2. Continue integrating the authenticated native transport with existing runtime-protocol authority
   for durable operation execution and correlated cancellation. Deny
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
