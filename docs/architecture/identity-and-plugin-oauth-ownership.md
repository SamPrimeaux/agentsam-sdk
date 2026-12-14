# AgentSam identity, provider credentials, and plugin authorization

This document defines the storage boundaries used by AgentSam SDK and Local Studio. The systems share account identity, but they are not interchangeable OAuth stores.

## Canonical responsibilities

| Store | Owns | Must not be used for |
|---|---|---|
| `agentsam_plugins` | Plugin definitions, provider identity, transport, catalog configuration and permission metadata | Per-account credentials or grants |
| `agentsam_plugin_installations` | Account-owned installation, enablement, instance/resource scope and health | OAuth secrets or provider tokens |
| `agentsam_tools` | Registered executable tool definitions and dispatch metadata, linked to plugin ownership | OAuth authorization state or credentials |
| `agentsam_plugin_oauth_states` | Short-lived, single-use outbound OAuth transactions for one account + plugin | Incoming OAuth client authorizations or provider token inventory |
| `agentsam_plugin_oauth_grants` | Encrypted outbound OAuth credentials attached to one account-owned plugin installation (provider or remote MCP) | AgentSam's inbound OAuth clients or a second provider-token registry |
| `user_oauth_tokens` | Legacy encrypted provider-token source retained for migration/backfill and standalone-host compatibility when no AgentSam plugin OAuth store is injected | The canonical Local Studio plugin OAuth store or AgentSam's inbound OAuth tokens |
| `identity_provider_connections` | Provider connection metadata and credential references; secret material stays in the vault/token store | A second copy of provider credentials |
| `oauth_clients`, `oauth_authorizations`, `oauth_access_tokens`, `oauth_refresh_tokens` | AgentSam-hosted inbound OAuth authorization server: registered clients, user approvals, bearer-token hashes and rotating refresh-token families | Outbound OAuth to Google, Cloudflare, GitHub or third-party MCP servers |

## OAuth flows

### Inbound OAuth (AgentSam is the authorization server)

External clients such as MCP clients, CLI clients and first-party apps authorize against AgentSam Remote Control. The issuer is hosted by Local Studio (`rc-product-host.js`); its adapter (`rc-hosted-oauth-store.js`) uses the existing hosted `oauth_*` tables plus the canonical `identity_oauth_resources` and `identity_oauth_scopes` registries. This is not a call into the legacy InnerAnimalMedia authorization server and does not create a second set of identity tables. `oauth_clients.owner_account_id` owns client registration; `oauth_authorizations.account_id` owns the authorization; `user_id` identifies the approving actor. Tenant identity is not part of the RC ownership or authorization contract.

Migration `1458_oauth_authorizations_expand.sql` added explicit `account_id`, `client_pk` and `resource_id` bindings while retaining `user_id` as the actor. The production backfill has account ownership for all 260 existing authorization rows; four unresolved `client_pk` values and 18 unresolved `resource_id` values remain nullable rather than being guessed. Migration `1460_agentsam_rc_oauth_tenant_retirement.sql` creates the missing `system_dcr` row in the existing `accounts` table, adjusts the existing account insert trigger so `type='system'` accounts do not require a login row (human/agent accounts still do), retires the obsolete RC connect URL and stale in-flight states, and removes the mandatory `tenant_id` columns from `oauth_clients` and `oauth_authorizations`. It preserves `owner_account_id`, `account_id`, `user_id` and existing token relationships.

### Outbound OAuth to a remote MCP plugin

`plugin-oauth.js` uses `agentsam_plugin_oauth_states` for short-lived, single-use outbound authorization state and `agentsam_plugin_oauth_grants` for the resulting persistent connection. The grant is installation-owned, not keyed by `(account_id, plugin_id)`: migration `1438_agentsam_plugin_oauth_unification.sql` defines `id` as the primary key and `installation_id` as `NOT NULL UNIQUE` with a foreign key to `agentsam_plugin_installations(id)`. This permits one account to have multiple installations of the same plugin, distinguished by `instance_key`, with one current grant per installation.

The store validates that the installation ID, account ID, plugin ID and provider agree before writing. Reads join the grant to the installation on all three ownership fields. `secret_ref` is a pointer to `plugin-oauth-grant:<grant-id>`, not another credential store. Grant ciphertext is vault-sealed with account + installation associated data. `grant_kind` distinguishes provider grants from remote-plugin grants.

Pending OAuth state is a short-lived bearer capability. State records can identify the flow kind, provider and installation; they are consumed once and expire. Disconnect, uninstall and removal must invalidate pending states in the same D1 batch that removes the grant/disables the installation. `plugin-oauth-state-lifecycle.js` centralizes that statement.

### Outbound OAuth to an external provider

AgentSam Local Studio stores provider OAuth credentials in `agentsam_plugin_oauth_grants`, attached to account-owned plugin installations. Migrations `1438_agentsam_plugin_oauth_unification.sql` and `1440_agentsam_plugin_oauth_provider_catchup.sql` migrate active provider credentials from `user_oauth_tokens` into installation-owned grants, including a catch-up for provider connections created after the first migration. Legacy ciphertext is retained in tagged formats (`legacy_user_oauth_v1` or `legacy_remote_mcp_v1`) and is rewrapped by `plugin-oauth-store.js` into the current `oauth-envelope-v1` Vault envelope on first credential use.

`user_oauth_tokens` remains a migration/backfill source and a compatibility path for standalone connector hosts that do not inject an AgentSam plugin OAuth store. AgentSam Local Studio injects that store; its runtime reads and writes plugin installations and grants instead. `identity_provider_connections` is metadata and a credential reference, not a second token store. In the hosted schema its historical `user_id` column has a foreign key to `accounts(id)` and a unique `(user_id, provider)` key; do not confuse it with the unbound `oauth_authorizations.user_id` field.

Provider callbacks must persist only the scopes actually granted by the provider. Requested scopes or previous scopes must not be silently unioned into the current token's grant.

Cloudflare's domain plugins intentionally share one Cloudflare account grant because the provider issues that credential for a Cloudflare account. The grant is attached to the canonical Cloudflare provider installation; domain-plugin installations reference it through `secret_ref` and `resource_scope_json`. Permission catalogs remain partitioned by plugin in `agentsam_plugins.config_json.oauth_permissions`, and each installation is evaluated against its own required scope pack and the actual scopes on the shared grant. This is not a reason to duplicate provider credentials per domain plugin.

## Portable identity versus hosted OAuth server

`packages/identity/migrations/sqlite/003_identity_oauth_server.sql` defines the optional portable `identity_oauth_*` pack for products that issue OAuth tokens themselves. It is not a rename migration for the hosted `oauth_*` tables. Hosted D1 and portable SQLite have different schemas and require an explicit adapter/contract if a customer product chooses to issue OAuth tokens. Do not apply the optional portable pack to the hosted business D1 as a second competing authorization server.

## Inbound OAuth contract

The AgentSam RC issuer and its persistence adapter ship together in Local Studio. The operational contract is:

1. DCR clients are registered in the existing `oauth_clients` table and owned by `owner_account_id` (the configured system registrant account).
2. User authorization records are stored in the existing `oauth_authorizations` table with `account_id` for the authorized account and `user_id` for the authenticated actor.
3. `client_pk` references the internal `oauth_clients.id`; `client_id` remains the public protocol identifier. `resource_id` binds the authorization to the protected resource.
4. `tenant_id` is not required, written, read, or used as an authorization fallback. Migration 1460 retires it from both client and authorization tables.
5. In-process MCP DCR/authorization requests and public issuer routes dispatch through the same `handleAgentSamRcProduct` implementation. Only paths the RC product does not own may fall through to the legacy Local Studio MCP dispatcher.
6. Authorization-code single use, PKCE, account membership, audience, granted scopes, refresh-token rotation and family revocation remain enforced by the portable RC authorization server over the existing hosted tables.
7. The catalog does not advertise the retired `/oauth/mcp/connect` URL. Local Studio starts the OAuth flow through its internal route. Successful authorization enables the installation unless the user explicitly set `config_json.user_disabled=1`; a default unconfigured row is not mistaken for a user-disabled plugin.

## Migration rules

1. Preserve the existing plugin catalog/install/grant tables as the plugin-system SSOT.
2. Keep inbound OAuth client/token lifecycle separate from outbound provider credentials and outbound plugin grants.
3. Keep ownership account-scoped. Plugin OAuth grants belong to one `agentsam_plugin_installations` row (`installation_id` is unique); the grant also records `account_id` and `plugin_id`, which the store verifies against that installation. Provider-account identity and granted scopes remain explicit on the grant. Inbound tokens retain their separate client, authorization and audience context.
4. Revoke/disable only the selected plugin or provider connection. Do not cascade a plugin disconnect into another plugin or an unrelated provider connection.
5. For a targeted migration, verify the affected code consumers, relevant production constraints and the records whose ownership is changing. A full-schema inventory is not a prerequisite for repairing a known broken lifecycle. Never drop unrelated tables or registries as part of a focused repair.
6. Schema changes must be additive/backward-compatible until the owning service has migrated, tested, and switched all reads/writes.

## Historical audit evidence (2026-12-05; before plugin OAuth migrations 1438/1440)

The counts below are a dated production snapshot from before migrations `1438` and `1440`; they are not a current inventory. Those migrations subsequently moved active provider credentials into installation-owned plugin grants. Re-query production before making present-day statements about row counts, refresh health or remaining legacy records.

- Production D1 contains 34 active `oauth_clients`, 254 approved `oauth_authorizations`, 171 `oauth_access_tokens`, and 171 `oauth_refresh_tokens`. At audit time there were 15 non-revoked/unexpired access tokens and 40 non-revoked, unexpired, unused refresh tokens. These are live records, not dead tables.
- Production D1 contains 3 `agentsam_plugin_oauth_grants`, 19 `agentsam_plugin_oauth_states`, and 28 `user_oauth_tokens` at audit time. All three plugin grants and all 19 plugin states resolve to canonical plugin rows; no orphan plugin IDs were found. All 19 states were expired (5 remained unconsumed), and no state used the malformed `agentsam-rc` key. No token or credential values are included here.
- The SDK repository has no source-code references to the deprecated `mcp_workspace_tokens` table. Production still contains 65 rows, including 24 currently active rows, so this table must not be dropped until the separate MCP server and deployed clients are audited and those active credentials are migrated or revoked deliberately.
- At the time of this 2026-12-05 snapshot, the SDK checkout contained the outbound plugin OAuth broker but no hosted inbound OAuth consumer. That ownership assumption was superseded on 2026-12-14: AgentSam RC's inbound issuer and hosted adapter now live in Local Studio, as documented above.
- At the time of the 2026-12-05 audit, `oauth_authorizations` still required `tenant_id` while token tables used `account_id`. This legacy contract is superseded by the account-owned RC issuer and migration 1460; `user_id` remains the authenticated actor and is not treated as an account ID.
- Migration `1430_agentsam_remote_control_registry.sql` used the plugin key `agentsam-rc` as an `agentsam_plugin_oauth_states.plugin_id` for any in-flight legacy states. That column stores the canonical `agentsam_plugins.id` (`plg_…`). Migration 1433 repairs only that exact value; production currently has zero rows with the bad value.
- Cloudflare currently has eight domain-plugin installations reporting `auth_error` against one inactive Local Studio Cloudflare credential (`ACCESS_EXPIRED_NO_REFRESH`). The credential still has an encrypted refresh token, so the connector recovery path can attempt provider-verified refresh; no token was read or modified during this audit.
