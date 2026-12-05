# Cloudflare connector — OAuth storage (SSOT)

## Single store

**`user_oauth_tokens`** (`provider = 'cloudflare'`) is the only connection credential table.

Legacy `agentsam_cloudflare_connections` is no longer written or read on the hot path.
A one-shot migrate in `routes.ensureTables` copies any remaining `status='connected'`
legacy rows into `user_oauth_tokens` (when vault can decrypt), then marks them superseded.

## Field mapping (former legacy columns)

| Legacy (`agentsam_cloudflare_connections`) | SSOT (`user_oauth_tokens`) |
|---|---|
| `cloudflare_account_id` | `account_identifier` + `metadata_json.cloudflare_account_id` |
| `scopes` | `scopes` / `scope` |
| `status` (`connected` / `superseded` / `revoked`) | `is_active` + `revoked_at` + `metadata_json.status` |
| `access_token_encrypted` | `access_token_encrypted` (connector AAD) or IAM-encrypted via host decrypt |
| `connection_id` | row `id` (or account_identifier for seed keys) |

No provider-specific columns added to `user_oauth_tokens` — it stays multi-provider.

Shape (migration 0024): `account_id` (accounts.id, `au_*`), `provider`, `account_identifier`, `access_token_encrypted`,
`refresh_token_encrypted`, `expires_at`, `scopes`, `metadata_json`, `is_active`, `revoked_at`, `last_refresh_*`,
`refresh_failure_count`, timestamps. Tokens are encrypted-only; display name / email / label live in `metadata_json`
(`display`, `email`, `label`). No tenant / workspace / person scoping.

## Three auth concerns (do not flatten)

| Lane | Tables | Purpose |
|---|---|---|
| AgentSam AS | `oauth_clients`, `oauth_access_tokens`, … | Tokens AgentSam **issues** to clients |
| Provider connections | `user_oauth_tokens` | Tokens Cloudflare/Google/GitHub **issue** to the user |
| Identity login | `identity_oauth_states` | Sign-in to AgentSam |
| OAuth CSRF/PKCE | `oauth_state_nonces` | Multi-provider, encrypted `code_verifier` |

## Readers / writers (SDK)

| Path | Behavior |
|---|---|
| `credential.js` | Reads `user_oauth_tokens`; refresh refuses a scope downgrade |
| `oauth-persist.js` | Canonical writer — persists the exact granted scope set and vault-sealed tokens; it does not invent a historical union |
| `routes.js` | Builds the requested union from existing grants + newly selected packs, stores it with PKCE state, and rejects callbacks that drop existing scopes |
| Host app | Passes the account-owned permission registry into `handleCloudflareConnectionRequest` |

## Provenance (`metadata_json`)

- `connected_via_client_id` — real Cloudflare OAuth client_id only
- `granted_at_capability_set` — optional capability ids that drove the request
- `cloudflare_account_id`
- `status` — `connected` | `superseded` | `revoked`

## Callback lanes (both kept — different jobs)

| Path | Job |
|---|---|
| `/api/connections/cloudflare/callback` | Resource connect → `user_oauth_tokens` |
| `/api/oauth/cloudflare/callback` | Identity login (Sign in with Cloudflare) |

## Plugin-pack isolation

Cloudflare domain plugins are independent installations, not independent provider token rows.

- `agentsam_plugins` owns the eight domain-plugin permission definitions and their scope packs.
- `agentsam_plugin_installations` owns each account's enabled/disabled state and readiness for each pack and Cloudflare account.
- `user_oauth_tokens` owns the shared Local Studio Cloudflare provider credential for that Cloudflare account.
- `agentsam_plugin_oauth_grants` is for OAuth credentials issued by remote MCP/plugin servers; it is not the Cloudflare provider-token store.

When a user authorizes another Cloudflare pack, the route requests the union of already-granted scopes and the newly selected pack. The callback must preserve all prior resource scopes before the shared token row can be replaced. A refresh response is not a consent operation and may not narrow the stored grant.

Disabling one Cloudflare pack changes only that installation's `user_disabled` preference. It must not revoke the shared Cloudflare token or alter another pack's installation.
