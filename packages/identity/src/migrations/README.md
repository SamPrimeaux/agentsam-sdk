# Identity storage and migrations

The IdentityStore contract is canonical across deployments. The migration trees and adapters
below describe physical storage compatibility, not separate identity authorities.

| Path | Authority |
|---|---|
| `packages/identity/migrations/sqlite/` | **Portable** `identity_*` SQL SSOT (`agentsam.identity` pack) |
| `packages/identity/src/migrations/` | **IAM-shaped** scaffold / history (accounts, auth_users, company, …) |

## When to use which

| Audience | Adapter | Schema |
|---|---|---|
| New customer clean D1 / local SQLite | `createSqliteIdentityAdapter` / `createPortableD1IdentityAdapter` | Portable pack via `applyPortableIdentityMigrations` |
| Existing InnerAnimalMedia / Local Studio hosted DB | `createIamCompatIdentityAdapter` (`createCloudflareD1Adapter` alias) | Existing account-owned IAM tables, mapped to the same IdentityStore contract |

## IAM-shaped tables in this directory

| Table | Purpose |
|-------|---------|
| `accounts` | Account SSOT on hosted IAM |
| `auth_users` | Login principal |
| `auth_sessions` | Browser/desktop sessions |
| `account_identities` | IdP linkage |
| `oauth_states` | Historical PKCE/state (note: missing `app_id` vs portable invariant) |
| `password_reset_tokens` | Historical SQL reset tokens — runtime recovery uses KV/`createPasswordResetService` |
| `company` | Hosted branding table |

Audit columns (`0005_session_audit_columns.sql`): `auth_sessions.revoke_reason`, `accounts.last_active_at`.

New generic scaffolds are generated from the `agentsam.identity` pack. Existing hosted tables remain supported through the compatibility adapter until an explicit data migration is proven safe.

Preserve historical migration files; do not create new product behavior in a storage adapter. Extend the shared contract and parity tests instead. OAuth authorization-server behavior is shared in `packages/identity/src/oauth/authorization-server.js`; the portable and account-owned D1 stores are adapters of the same OAuthStore contract.
