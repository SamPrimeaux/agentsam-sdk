# Cloudflare OAuth — AgentSam Local Studio

**Client:** AgentSam Local Studio · Authorization Code + PKCE · public client

## Separate OAuth flows

| Flow | Start | Callback | Purpose |
|---|---|---|---|
| Cloudflare identity sign-in | `/api/oauth/cloudflare/start?next=/agentsam` | `/api/oauth/cloudflare/callback` | Sign in with Cloudflare; not the account-resource connector |
| Cloudflare account resources | `/api/connections/cloudflare/start?packs=<plugin-key>` | `/api/connections/cloudflare/callback` | Authorize one or more Cloudflare domain plugin packs |
| InnerAnimalMedia platform identity | `/api/oauth/inneranimalmedia/start` | `/api/oauth/inneranimalmedia/callback` | IAM/platform identity |
| Legacy IAM alias | `/api/oauth/iam/start` | `/api/oauth/iam/callback` | Compatibility only |

**Authority boundary:** Local Studio owns its users, sessions, account authorization
and provider-connection records in its own D1. Browser sessions and native CLI
session IDs are validated locally. Cloudflare account-resource OAuth is handled
by this Worker and persists credentials through account-owned plugin installations
and Local Studio's `agentsam_plugin_oauth_grants` store.
Neither flow calls the InnerAnimalMedia IAM Worker to resolve account ownership
or permissions.

The InnerAnimalMedia platform identity routes above are an optional external
provider integration, not Local Studio's login authority. They remain disabled
unless an issuer and OAuth client credentials are explicitly configured. The
normal AgentSam CLI login uses Local Studio's native PKCE handoff and does not
require an IAM OAuth client or `IAM_OAUTH_ISSUER`.

A browser GET to the account-resource start route redirects to Cloudflare. A
fetch request with `Accept: application/json` returns `{ authorize_url }`.

## Cloudflare domain plugins

The account-resource permission catalog is database-owned and aggregated from
`agentsam_plugins.config_json.oauth_permissions`. The eight plugin rows are:

- `cloudflare-developer-platform` — 65 scopes
- `cloudflare-ai-services` — 24 scopes
- `cloudflare-zone-management` — 67 scopes
- `cloudflare-app-security` — 60 scopes
- `cloudflare-zero-trust` — 74 scopes
- `cloudflare-network-observability` — 46 scopes
- `cloudflare-media-messaging` — 20 scopes
- `cloudflare-account-resources` — 18 scopes

The partition contains all 374 scopes from the supplied Local Studio inventory
exactly once. The prior catalog has 39 named OAuth permission bundles attached
to the relevant plugins. They expand into OAuth scopes; they are not 39
registered AgentSam runtime tools. The 374 OAuth scopes are not a claim that
374 API tools have been implemented.

All packs use the baseline scopes `account-settings.read`, `user-details.read`,
`memberships.read` and `offline_access`. There are no default packs or default
capabilities, and full-catalog opt-in is disabled. A plugin connect link
requests that plugin's pack, not every Cloudflare permission.

### Cloudflare OAuth client configuration to verify

The client is a public browser/desktop-style PKCE client. Its Cloudflare
registration should have:

- `response_types`: `code`
- `grant_types`: `authorization_code` and `refresh_token`
- `token_endpoint_auth_method`: `none`
- PKCE: `S256`
- Redirect URI: `https://agentsam.inneranimalmedia.com/api/connections/cloudflare/callback`
- `scopes`: the 373 non-protocol scopes from the approved inventory
- `optional_scopes`: the 370 plugin-specific scopes if users should be able to
  decline a selected pack; keep `account-settings.read`, `user-details.read` and
  `memberships.read` required.
- `offline_access` is included in the Local Studio baseline but Cloudflare
  manages it as a protocol scope; it is not an optional scope.

Cloudflare treats selected scopes as required by default. Optional scopes must
also appear in the client's `scopes` list. `offline_access` cannot be optional
and Cloudflare adds or removes it automatically based on the client's grant and
response types. See the official
[Create an OAuth client](https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/)
guide and [OAuth client API schema](https://developers.cloudflare.com/api/resources/iam/subresources/oauth_clients/methods/create/).

The account-resource redirect above is distinct from the Cloudflare identity
sign-in callback `/api/oauth/cloudflare/callback`. It is also unrelated to the
GitHub App user-authorization callback.

## Token and plugin ownership

AgentSam Local Studio's durable OAuth credential authority is
`agentsam_plugin_oauth_grants`. Each grant belongs to one account-owned
`agentsam_plugin_installations` row and is uniquely identified by
`installation_id`. The grant stores `grant_kind` (`provider` or
`remote_plugin`), provider/account identity, granted scopes, issuer/resource
metadata, refresh state and Vault-sealed credential ciphertext.

Migrations `1438_agentsam_plugin_oauth_unification.sql` and
`1440_agentsam_plugin_oauth_provider_catchup.sql` migrate active provider
credentials from `user_oauth_tokens` into installation-owned grants. Legacy
ciphertext is retained in tagged formats and rewrapped into the current
`oauth-envelope-v1` format by `plugin-oauth-store.js` on first credential use.
`user_oauth_tokens` remains a legacy migration/backfill source and a
standalone-host compatibility path when no AgentSam plugin OAuth store is
injected. Local Studio injects the plugin store and uses installation-owned
grants at runtime.

Cloudflare's domain-plugin installations remain separate so each has its own
permission pack and health/setup state. They can reference the same Cloudflare
provider grant for the same account through `secret_ref` and
`resource_scope_json`; the provider grant is attached to the canonical
Cloudflare provider installation. Evaluate each plugin's required scope pack
against the actual scopes reported by the provider. Do not union requested or
historical scopes into the granted set.

Remote MCP grants use the same table with `grant_kind='remote_plugin'` and
retain their `resource_url` and `issuer_url` as part of the authorization
identity. Custom AgentSam MCP integrations keep their own resource URLs,
including the `plugins.inneranimalmedia.com` family and the separate
`mcp.inneranimalmedia.com` service.

The hidden `cloudflare-api-runtime` row dispatches the existing Cloudflare
API/docs tools. It does not own the permission catalog. Runtime materialization
uses `preserveRegistry: true`; the domain plugin rows own the OAuth scopes.

## Token renewal

`offline_access` is part of the baseline. The Cloudflare OAuth client must be
configured to issue refresh tokens for the authorization-code flow. If the
token response contains no refresh token, the access token can expire and the
stored connection can report `ACCESS_EXPIRED_NO_REFRESH`. Treat that as a
connection-health condition: inspect the current grant's refresh metadata and
provider client configuration, then request a fresh authorization when the
provider confirms re-consent is required. This document does not assert the
current production status of any grant.

## D1 tables

| Table | Role |
|---|---|
| `oauth_state_nonces` | Short-lived PKCE state for `/api/connections/cloudflare/*` |
| `identity_oauth_states` | Short-lived PKCE state for identity sign-in |
| `agentsam_plugin_oauth_states` | Short-lived, single-use outbound OAuth state for provider and remote-plugin flows |
| `agentsam_plugin_oauth_grants` | Canonical installation-owned provider and remote-plugin grants; Vault-sealed credentials and granted scopes |
| `agentsam_plugin_installations` | Account-scoped plugin instances; own grants or reference a shared provider grant through `secret_ref` |
| `agentsam_plugins` | Global plugin catalog and plugin-owned OAuth permission packs |
| `user_oauth_tokens` | Legacy migration/backfill source and standalone-host compatibility store; not Local Studio's active grant authority |
| `agentsam_cloudflare_connections` | Legacy; do not write new rows |
| `agentsam_cloudflare_oauth_state` | Legacy connector state; prefer `oauth_state_nonces` |

Vault seals token material; durable D1 rows must not store raw access or refresh
token plaintext when the vault is configured.
