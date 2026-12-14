# Identity schema mapping — portable ↔ Cloudflare D1 (IAM compat)

Portable SQLite (`packages/identity/migrations/sqlite/`) is the product schema.
The IAM-compat adapter maps existing hosted table names without requiring a big-bang rename.

| Portable (SQLite / portable D1) | Hosted D1 (IAM compat) | Notes |
|---|---|---|
| `identity_users` / account plane | **`accounts`** + `auth_users` | **Account SSOT** — row of record |
| `identity_external_accounts` | `account_identities` | IdP linkage only |
| `identity_sessions` (+ `type`) | `auth_sessions` (+ `type`) | browser / desktop |
| `identity_auth_events` | `auth_event_log` | Same semantics |
| `identity_oauth_transactions` (+ native cols) | `identity_oauth_states` | Requires `app_id NOT NULL`; native cols optional |
| `identity_native_handoffs` | `identity_native_handoffs` | Single-use desktop pickup |
| `identity_companies` | `company` | Branding / host resolution |
| `identity_provider_connections` | `identity_provider_connections` | Added to the existing hosted business DB by Local Studio migration 1397; `credential_ref` only — never raw secrets. Local Studio plugin/provider OAuth material is stored in installation-owned `agentsam_plugin_oauth_grants`; `user_oauth_tokens` remains a legacy migration and standalone-host compatibility source.
| `identity_app_registry` | cache of `agentsam.app.json` | Disk manifests remain SSOT |
| `identity_route_registry` | projection cache | Disk manifests remain SSOT |
| `identity_oauth_clients` … | optional `identity.oauth-server` pack | Portable SQLite pack only. It is not a direct mapping to the hosted MCP authorization server tables (`oauth_clients`, `oauth_authorizations`, `oauth_access_tokens`, `oauth_refresh_tokens`). Hosted OAuth is owned by the authorization-server service; use its service contract/adapter rather than creating a second OAuth server schema in hosted D1. |

Password recovery is **not** a portable core table. Local Studio's IAM-compatible deployment uses the existing hosted `identity_recovery_attempts` table in the same business D1 database, with HMAC-only code hashes, attempt limits, one-time consumption, and session revocation. Portable deployments may continue to inject a `{get,put,delete}` store into `createPasswordResetService`.

## Schema version

Portable adapters read `identity_schema_meta.schema_version`. Lane 1 requires version **2** (after `005_identity_company_native.sql`). Missing `app_id` on OAuth transactions is an `IdentitySchemaError`, not a soft downgrade.

## Packs

| Pack | Apply when |
|---|---|
| `identity.core` | Always (local + hosted portable) |
| `identity.oauth-client` | Signing into external IdPs |
| `identity.oauth-server` | Product issues its own codes/tokens |

Family manifest: `packages/identity/schema/agentsam.identity/manifest.json`
Generic contract: `protocol/database/agentsam.schema-pack.v1.schema.json`
