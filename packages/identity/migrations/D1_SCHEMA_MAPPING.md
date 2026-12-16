# Identity schema mapping — portable ↔ Cloudflare D1 (IAM compat)

There is one logical IdentityStore and one identity policy. SQLite, portable D1 and the
existing account-owned production D1 are storage targets, not separate identity systems.
Adapters translate the current physical table layouts without requiring a destructive
big-bang rename. `accounts.id` remains the account authority in every layout.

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
| `identity_oauth_clients` … | account-owned `oauth_*` tables | Different physical layouts implementing the same provider-neutral OAuthStore contract. `createPortableOAuthStore` targets portable `identity_oauth_*`; `createAccountOwnedD1OAuthStore` targets the existing account-owned `oauth_*` tables. Both are consumed by the same `createAuthorizationServer` core and share the canonical resource/scope registry. Do not create a second OAuth server or duplicate hosted tables. |

Password recovery is **not** a portable core table. Local Studio's IAM-compatible deployment uses the existing hosted `identity_recovery_attempts` table in the same business D1 database, with HMAC-only code hashes, attempt limits, one-time consumption, and session revocation. Portable deployments may continue to inject a `{get,put,delete}` store into `createPasswordResetService`.

## Contract rules

- Storage adapters translate schemas; they must not fork account, session, authorization or revocation policy.
- Both OAuth persistence adapters implement `OAUTH_STORE_METHODS`; the authorization server validates this at startup.
- Native account sessions, provider login transactions, OAuth client grants and provider resource grants are distinct credential/transaction records. They must not be substituted for one another.
- Existing hosted rows remain in their current tables until a tested, reversible data migration is explicitly required.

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
