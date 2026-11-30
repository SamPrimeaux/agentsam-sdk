# Plugin and MCP catalog: discovery and install

The catalog is the `agentsam_plugins` table in D1. Nothing is read from environment
variables or fetched from configured catalog URLs, so adding a plugin or MCP needs no code
change and no deploy.

## Definitions

- **Platform definitions** are visible to every account.
- **Custom MCP definitions** (`metadata_json.custom_mcp = true`) are created from
  Settings → Customize → MCPs by pasting a server URL (`POST /api/plugins/mcp`). Ownership is
  `agentsam_plugin_installations.account_id`: a custom definition is listed, renamed, health-checked
  and removed only by an account that holds its installation, and it cannot be installed from the
  catalog. Its key is derived from the account and URL, so accounts never share one.
- Curated definitions publish `config_json.tool_permissions` (explicit allow-list, scopes,
  approval flags). Definitions without it are *generic*: every tool the server advertises is
  registered, with `readOnlyHint: true` → read, anything else → write that requires approval.
- A first-party definition may declare `config_json.service_binding` (a Worker service binding
  name) to route its traffic over that binding. 

## Gates (kept separate)

1. **Definition** exists in D1.
2. **Install** (`POST /api/plugins/install`, or registering a custom URL) creates the account's
   installation (`instance_key = 'catalog-v1'` for MCP). No tools are registered.
3. **Connect** (`POST /api/plugins/:id/oauth/start`) runs OAuth 2.1 + PKCE. Only after a
   successful authenticated `tools/list` are tools written to `agentsam_tools`.
4. **Health** (`POST /api/plugins/:id/health`) performs a real MCP initialize + `tools/list` and
   records the result on the installation and in `agentsam_plugin_health_checks`.

## Custom MCP discovery

Registration discovers the server's authorization with the standard MCP flow: RFC 9728
protected-resource metadata, then RFC 8414 (or OpenID) authorization-server metadata. It
requires S256 PKCE and dynamic client registration. Only public `https` hosts are accepted;
redirects are never followed; responses are size- and time-bounded. Servers that use neither
(no auth, API keys, pre-registered clients) are not supported yet and are rejected with a
clear error.

## Removing

`DELETE /api/plugins/:id` removes a custom MCP completely (tools, grant, installation,
definition). For platform definitions it removes only the account's installation, and only
after the plugin is disconnected.
