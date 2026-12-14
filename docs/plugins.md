# AgentSam plugins

AgentSam plugins are account-scoped installations recorded in `agentsam_plugins`
and `agentsam_plugin_installations`. Plugin manifests own capabilities and
permission metadata; Local Studio OAuth credentials are stored in
`agentsam_plugin_oauth_grants`, attached to their owning installations.

## Cloudflare provider plugin family

Cloudflare is not one generic `agentsam-mcp` connection. The Local Studio
Cloudflare OAuth catalog is divided into eight database-owned plugins. Each
plugin owns its own `config_json.oauth_permissions` pack and its own account
installation, while sharing the Cloudflare provider grant for the same
Cloudflare account.

| Plugin key | Scope inventory | OAuth permission bundles | Responsibility |
|---|---:|---:|---|
| `cloudflare-developer-platform` | 65 | 19 | Workers, Pages, D1, R2, KV, Queues, Pipelines, Containers and developer tooling |
| `cloudflare-ai-services` | 24 | 5 | Workers AI, AI Gateway, AI Search, Agents Gateway and AutoRAG |
| `cloudflare-zone-management` | 67 | 5 | DNS, zones, rules, SSL, cache and traffic configuration |
| `cloudflare-app-security` | 60 | 2 | WAF, bot management, DDoS, URL scanning and application protection |
| `cloudflare-zero-trust` | 74 | 1 | Access, identity, policies, devices, service tokens and tunnels |
| `cloudflare-network-observability` | 46 | 1 | Network services, load balancing, health checks, analytics and logs |
| `cloudflare-media-messaging` | 20 | 5 | Images, Stream, Calls, Realtime and email services |
| `cloudflare-account-resources` | 18 | 1 | Account settings, memberships, registrar, notifications and shared resources |
| **Total** | **374** | **39** | **All supplied Cloudflare OAuth scopes are assigned exactly once** |

The 374 entries are Cloudflare OAuth **permission scopes**, not 374
implemented AgentSam tools. The 39 entries are named OAuth permission bundles
from the earlier catalog, represented by the connector catalog capabilities
field. They expand to scopes; they are not 39 registered AgentSam runtime tools.
Scope availability does not claim that every Cloudflare API operation already
has a typed AgentSam tool.

The four baseline scopes are `account-settings.read`, `user-details.read`,
`memberships.read` and `offline_access`. No plugin requests a default pack or a
default capability. Full-catalog opt-in is disabled. Connecting a pack requests
its own scope subset plus those baseline scopes.

### Shared Cloudflare provider grant, separate plugin installations

- AgentSam Local Studio's canonical OAuth credential store is
  `agentsam_plugin_oauth_grants`. Each grant belongs to one account-owned
  `agentsam_plugin_installations` row; `installation_id` is unique.
- Migrations `1438_agentsam_plugin_oauth_unification.sql` and
  `1440_agentsam_plugin_oauth_provider_catchup.sql` move active provider and
  remote-MCP credentials into this installation-owned grant store.
- Cloudflare domain plugins have separate installations and permission packs,
  but may reference the same Cloudflare provider grant for the same account via
  `secret_ref` and `resource_scope_json`. The provider grant is attached to the
  canonical Cloudflare provider installation.
- `user_oauth_tokens` is retained as a legacy migration/backfill source and as
  a compatibility path for standalone connector hosts that do not inject the
  AgentSam plugin OAuth store. Local Studio injects the plugin store and should
  read/write its grants rather than `user_oauth_tokens` at runtime.
- Persist only the actual scope set granted by the provider. Do not union
  requested or historical scopes into a token's granted permissions; evaluate
  each domain plugin's required pack against the provider-reported scopes.
- The plugin-owned catalog is aggregated by
  `cloudflare-plugin-permission-registry.js`; runtime installation must use
  `preserveRegistry: true` so it cannot overwrite database-owned permissions.

`cloudflare-api-runtime` is the hidden Local Studio dispatcher for the existing
Cloudflare docs/search/execute tools. It is not the owner of OAuth permissions
and is not an AgentSam-hosted MCP server. The old Cloudflare row named
`agentsam-mcp` is migrated to this clearer runtime identity; the `agentsam-mcp`
name remains reserved for AgentSam's own MCP product namespace.

### AgentSam-hosted MCPs remain separate

The existing custom MCP integrations keep their own endpoints and resource
identities:

- `agentsam-brand`, `agentsam-campaign` and `agentsam-sales` use their
  respective paths under `https://plugins.inneranimalmedia.com/mcp/`.
- `inneranimalmedia-mcp-server` uses
  `https://mcp.inneranimalmedia.com/mcp` and its own IAM authorization.

Do not rewrite these resource URLs to the Cloudflare API endpoint or assume
that every Local Studio OAuth integration uses the public plugins host.
`inneranimalmedia-cf-oauth` is also a separate host-owned Cloudflare OAuth lane.

### CLI

Connect one Cloudflare permission family at a time:

```sh
agentsam plugins install @cloudflare-api-runtime
agentsam plugins connect @cloudflare-api-runtime --pack cloudflare-developer-platform
agentsam plugins connect @cloudflare-api-runtime --pack cloudflare-ai-services
```

Use another pack key from the table with `--pack` when needed. The shared
Cloudflare token accumulates the granted scopes for that same Cloudflare
account; each plugin's installation status is calculated against its own pack.

## Browser MCP — local Chrome extension

Browser MCP is an additional **device-local** plugin. It does not use the
Cloudflare Worker as a browser proxy and does not ask users to export Chrome
cookies, credentials, or the Browser MCP daemon token. Browser MCP's own
daemon and Chrome extension enforce the six-digit pairing step.

On the machine running AgentSam (Node.js 20+; the SDK itself requires Node 22+):

```sh
agentsam plugins install @browsermcp
agentsam plugins connect @browsermcp --client agentsam
agentsam mcp doctor browsermcp --json
agentsam mcp tools browsermcp --json
```

The local MCP authority is `~/.agentsam/mcp/browsermcp.json`; the
independent AgentSam-app adapter is `~/.agentsam/mcp.json`.
You can also use `agentsam mcp add browsermcp --client cursor` or
`--client claude` to sync the documented **stdio** configuration to those
local applications without overwriting unrelated servers.

The CLI starts `npx @browsermcp/mcp@latest` and uses the official
`@modelcontextprotocol/sdk` stdio client to initialize, list, and call real
tools. It only accepts this reviewed Browser MCP executable and arguments.
It will never execute a local program supplied by a remote catalog.

After starting the server, open the **Browser MCP Chrome extension**, verify
that its six-digit code matches the code in the agent's response, and click
**Allow**. This is a user-controlled security boundary. Do not approve a
mismatched or unexpected code.

To exercise the tool after pairing:

```sh
agentsam mcp call browsermcp --tool browser \
  --input '{"commands":"goto https://browsermcp.io\nget title"}' --json
```

Tool discovery or successful MCP initialization **does not prove the Chrome
extension is paired**. The plugin reports pairing as unverified until an
actual authorized browser command succeeds. Account registration alone
does not create executable D1 tool rows: tools are discovered from the live
local MCP session.

**Host boundary:** the browser integration works only inside a supported
local CLI/desktop agent host. Hosted Cloudflare Workers and ChatGPT remote
connectors cannot start the user-device stdio process, and are deliberately
refused as execution destinations. A separate, authenticated device bridge
would be required before a hosted Studio chat could invoke this MCP server.

Sources: https://browsermcp.io/docs/ai-apps and
https://browsermcp.io/docs/how-it-works
