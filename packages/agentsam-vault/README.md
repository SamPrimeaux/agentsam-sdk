# AgentSam Credential System

AgentSam Vault is the account-scoped key and secret authority. It is not a
plain encrypted API-key bag: `src/key-management.js` provides provider-managed
keys, BYOK imports, HYOK/XKS/HSM custody adapters, envelope encryption, policy
authorization, version rotation, revocation, retirement and audit events.

Raw key material is only held in memory for provider-managed/BYOK operations
and is envelope-wrapped under `VAULT_MASTER_KEY` before persistence. HYOK, XKS
and HSM adapters receive lifecycle requests and external references; raw
customer key material never crosses into the AgentSam process.

The D1 schema for the authority is `migrations/d1/0042_vault_key_management.sql`.
Use `createD1VaultKeyStore(db)` with `createVaultKeyManager(...)` at the host
boundary. Applications and runtimes consume the manager; they do not own keys.

## Answers (current Worker)

### How does `/api/vault/*` work?

```
Browser /settings/keys
        │
        ▼
POST /api/vault/secrets  { service_name, value }
        │
        ▼
AES-256-GCM encrypt with VAULT_MASTER_KEY
  AAD = userId:service:name
        │
        ▼
D1 user_secrets (ciphertext + metadata + last4)
        │
GET list → metadata only (never plaintext)
POST unwrap → service lane only (bridge / internal)
```

Credential and bridge lanes:

| Lane | Header / cookie | Use |
|---|---|---|
| Browser session | identity session cookie | user manages their own BYOK keys |
| Account API key | client `AGENTSAM_API_KEY=aak_*` | account-scoped SDK/CLI and ACP/MCP access |
| Account service key | client `AGENTSAM_BRIDGE_KEY=brk_*` | scoped machine bridge APIs; not vault CRUD |
| Platform bridge secret | Worker `env.AGENTSAM_BRIDGE_KEY` | internal platform-to-platform calls only; never issued to customers |

The /api/vault/secrets endpoints remain browser-session only. Account aak_* and service brk_* credentials authenticate supported SDK/CLI and bridge APIs; they do not authorize vault secret CRUD or BYOK unwrapping. The platform Worker secret is a separate value.

## VAULT_MASTER_KEY format

Required:

```
v1.<base64 of exactly 32 bytes>
```

Generate / rotate:

```bash
node -e "import('node:crypto').then(({randomBytes})=>console.log('v1.'+randomBytes(32).toString('base64')))" \
  | npx wrangler secret put VAULT_MASTER_KEY -c apps/local-studio/backend/wrangler.jsonc
```

Or: `node apps/local-studio/scripts/ensure-vault-secret.mjs` (mints `v1.` when missing; does **not** rotate an existing secret).

Arbitrary strings are **rejected** (no silent truncate/hash).

### App-owned keys (no cross-app coupling)

Each Worker owns its own `VAULT_MASTER_KEY`. Rotating Local Studio (`agentsam-sdk` Worker via `apps/local-studio/backend/wrangler.jsonc`) has **zero** effect on Inner Animal Media’s Worker secret of the same name, and vice versa. Never copy a vault master key between apps.

### After rotation — BYOK re-save

Existing `user_secrets` ciphertext encrypted under the previous master key will not decrypt. There is no safe server-side re-encrypt without plaintext.

Operational plan:

1. Rotate `VAULT_MASTER_KEY` on the target Worker only (pipe into `wrangler secret put`; never log/print the value).
2. Deploy that Worker so runtime imports the new `v1.` key.
3. In Local Studio → **Settings → Keys**, delete orphaned provider rows (or they will fail on unwrap), then re-enter each BYOK value and save. New ciphertext is sealed under the new key.
4. Do **not** bulk-wipe shared D1 `user_secrets` unless you intend to invalidate every consumer of that table — scope cleanup to the users/services you manage in this app.

### Where is `AGENTSAM_API_KEY` minted / used?

| Concern | Detail |
|---|---|
| Format | `aak_*` |
| Store | IAM D1 `agentsam_api_credentials` (**hash only**) |
| Verify | `lookupAccountApiKey` in Local Studio; control-plane compatibility resolver remains separate |
| Consume | `Authorization: Bearer aak_…` in SDK/CLI for remote control-plane |
| Env | Customer or CLI sets `AGENTSAM_API_KEY` in its client environment; Settings is the primary minting UI |
| Not | Browser OAuth session, bridge key, or vault ciphertext |

The credential manager is now live in Local Studio **Settings → Keys → AgentSam keys**. It mints both account (`aak_*`) and service (`brk_*`) credentials through the host API. Only SHA-256 hashes are stored in `agentsam_api_credentials`; plaintext is returned once at creation or rotation.

Account keys are account-bound and may use the account-wide or restricted permission modes. Service keys are account-bound, cannot receive wildcard authority, and require explicit scopes. The currently enforced service scopes are `models.list`, `models.invoke`, `models.visibility.write`, `health.diagnostics.read`, `mcp.servers.read`, `mcp.servers.write`, `workspace.read`, `workspace.stat`, `workspace.list`. The UI exposes only these enforced service scopes.

Rotation mints a replacement and revokes the prior credential; revocation is account-scoped. A `brk_*` credential is resolved from D1 and checked against the active capability registry. It is not compared with the platform Worker secret. The platform `env.AGENTSAM_BRIDGE_KEY` remains private to trusted internal calls.

## New packages (this change)

```
packages/agentsam-vault/        contracts, AES-GCM, provider registry, resolver
packages/agentsam-key-manager/  SensitiveInput, KeysPage, IntegrationsPage, SettingsKeysPage
```

Local Studio `/settings/keys` and `/settings/integrations` now consume key-manager; vault API remains the hosted backend.

## Authority split (from your CF dashboard)

| Secret / var | Role |
|---|---|
| `VAULT_MASTER_KEY` | Encrypt user_secrets |
| `AGENTSAM_BRIDGE_KEY` | Client `brk_*` service credential; Worker `env.AGENTSAM_BRIDGE_KEY` remains a separate platform-only secret |
| `IAM_CLIENT_ID` / `IAM_CLIENT_SECRET` | Hosted OAuth confidential client |
| `CLOUDFLARE_OAUTH_CLIENT_ID` (+ optional secret) | CF OAuth (PKCE-only OK without secret) |
| `OPENAI_API_KEY` etc. | Env fallback until vault wins |
| `AGENTSAM_API_KEY` | Delegated `aak_*` for customers' Workers |
