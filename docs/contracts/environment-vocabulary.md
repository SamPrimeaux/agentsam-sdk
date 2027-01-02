# Environment vocabulary

**Authority:** `agentsam-sdk`
**Companion:** [`docs/AUTH_IDENTITY_CONTRACT.md`](../AUTH_IDENTITY_CONTRACT.md) · `packages/identity/src/contracts/auth-config.js`
**Rule:** names and classification only. Never log or document secret values. Do not remove aliases until call-site audit clears them.

This document is the law for env naming across AgentSam CLI, Local Studio, Identity, and Vault. It exists so sessions stop inventing tribal aliases.

**Portable Local Studio rule:** the packaged UI is portable, while storage authority is installation policy. Official connected AgentSam builds use the configured identity service/main DB for account truth, local SQLite for device state, and the OS secure store for credentials. `IAM_*` variables are optional remote-adapter/deployment configuration and must never turn a company host into intrinsic APP identity. Explicit standalone products may choose the SQLite identity adapter.

---

## Three lanes (do not flatten)

| Lane | Variables | Who it authenticates | Used by |
| --- | --- | --- | --- |
| **Account / platform** | `AGENTSAM_API_KEY` (`aak_*`) | Delegated account authority owned by `accounts.id` | CLI, SDK and account-scoped API calls |
| **Bridge / service / connection** | `AGENTSAM_BRIDGE_KEY` | Existing bridge slot: `brk_*` service key in SDK callers, `agsc_*` connection secret in an ExecOS profile, or the existing static secret in a Worker environment | Existing service, machine-connection and Worker-to-Worker paths; each verifier remains context-specific |
| **OAuth app (Identity)** | `IAM_CLIENT_ID`, `IAM_CLIENT_SECRET`, `IAM_OAUTH_ISSUER` (+ compat `IAM_ORIGIN`) | An installation as a client of an explicitly configured remote identity authority | Hosted/customer Worker or other remote-identity adapter; **not required by portable Local Studio desktop** |

Provider API keys (`OPENAI_*`, `CLOUDFLARE_API_TOKEN`, …) are a **fourth** lane: external vendor credentials managed by vault/Connections — never aliases of the three lanes above.

### Customer mental model

```text
User 123 opts into the configured AgentSam platform Identity (when connected)
     ↓
On User 123's machine:
  source ~/.agentsam/load-agent-env.sh (connected-platform example)
    → eval "$(agentsam env shell --profile default)"
    → loads THEIR account credential and applicable Identity configuration
       from THEIR keychain/vault (never another user's home)
     ↓
User 123 runs `agentsam terminal enroll … --pair` (ExecOS terminal lifecycle; AgentSam RC is `agentsam rc machines …`)
     → AGENTSAM_BRIDGE_KEY written for ONE terminal_connection
       into ~/.execos/profiles/<instance_id>.env on THAT machine
     ↓
User 123 connects Cloudflare / GitHub / GCP / models as Provider Connections
```

`AGENTSAM_API_KEY` (`aak_*`) = “what can this account do on AgentSam.”
`AGENTSAM_BRIDGE_KEY` keeps its existing context-specific role: `brk_*` service credential for SDK callers, `agsc_*` secret for one `terminal_connection` in an ExecOS profile, and the existing static secret in a Worker environment for trusted Worker-to-Worker calls. The `tcc_*` value is the terminal credential row ID, not the raw secret prefix. Do not introduce replacement environment variables or merge these existing verification paths.
`IAM_CLIENT_ID` + `IAM_OAUTH_ISSUER` = platform Identity wiring so User 123’s CLI/app can talk to our issuer (plus `IAM_CLIENT_SECRET` only on server/workers).

#### `load-agent-env.sh` vs `env.d/inneranimalmedia.env`

| Path | Role |
| --- | --- |
| `source ~/.agentsam/load-agent-env.sh` | **Canonical customer path.** Resolves `--profile default` from that user’s keychain/vault. This is where account accreditation belongs. |
| `~/.agentsam/env.d/inneranimalmedia.env` | **Per-machine compat file** written by `agentsam env init/export` under **that user’s** `$HOME`. Not a shared template of anyone else’s secrets. User 123 never receives Sam’s `env.d` file — they get their own after *their* `api-key create` / `env init`. |

Do not copy another operator’s `~/.agentsam/env.d/*.env` between machines. Mint or export on the destination account.

---

## AgentSam keys vs Google Cloud service-account keys

These are **parallel authority systems**. Do not rename Google `KEY_ORIGIN` fields in place.

| Concept | Issuer | Lives in | Authenticates | Google `KEY_ORIGIN` analogy (AgentSam overlay only) |
| --- | --- | --- | --- | --- |
| `AGENTSAM_API_KEY` (`aak_*`) | Inner Animal Media / AgentSam | vault / keychain | Human/account on AgentSam platform | `USER_MANAGED` + `INNERANIMALMEDIA_PROVIDED` |
| `AGENTSAM_BRIDGE_KEY` | Inner Animal Media (machine mint) | Worker secret / vault | Machine↔ExecOS/Worker to AgentSam APIs | `SYSTEM_MANAGED` + `INNERANIMALMEDIA_PROVIDED` |
| Google user ADC / `gcloud auth` | Google user OAuth | gcloud / ADC | Human operating GCP | n/a (user session, not SA key) |
| GCP SA `SYSTEM_MANAGED` key | Google | Google IAM | Google runtime for that SA | stays `GOOGLE_PROVIDED` |
| GCP SA `USER_MANAGED` JSON key | Google (operator-downloaded) | whoever stored the JSON | That SA via private key file | stays `GOOGLE_PROVIDED` — prefer delete/rotate |

**Product UI may show a unified inventory table** with an AgentSam overlay column (`agentsam_origin_label`).
**Google’s API metadata must remain truthful** (`GOOGLE_PROVIDED`). We never claim Google minted an InnerAnimalMedia key.

How Local Studio Connections compose:

```text
Local Studio
  ├── Identity login          → IAM_CLIENT_* + browser session
  ├── Account API             → AGENTSAM_API_KEY
  ├── This Mac / ExecOS       → AGENTSAM_BRIDGE_KEY (+ local device provider)
  └── Google Cloud connection → user's Google OAuth + discovered projects/VMs/SAs/billing
```

`agentsam google-cloud iam service-accounts list` discovers **customer GCP** workload identities.
It does **not** mint `AGENTSAM_*` keys into Google IAM.

See also: [`docs/contracts/google-cloud-oauth-setup.md`](./google-cloud-oauth-setup.md) for Path A (`agentsam gcloud auth login`) vs Path B (hosted `agentsam.inneranimalmedia.com` Google OAuth).

---

## Classification legend

| Class | Meaning |
| --- | --- |
| `canonical` | Prefer in new code |
| `compatibility_alias` | Keep until zero call sites |
| `provider_native` | Owned by external CLI/SDK |
| `application_config` | Non-secret wiring |
| `user_credential` | Human/account delegated secret |
| `machine_credential` | Host/integration secret |
| `server_secret` | Worker/server only — never browser |
| `browser_safe` | Public by OAuth design |
| `deprecated` | Stop using |
| `unknown` | Needs owner decision |

---

## Normalization table

| current name | canonical name | owner | secret? | class | migration |
| --- | --- | --- | --- | --- | --- |
| `AGENTSAM_API_KEY` | same | AgentSam account | yes | user_credential / canonical | vault + keychain via `agentsam env` |
| `IAM_API_KEY` | `AGENTSAM_API_KEY` | legacy | yes | compatibility_alias | rewrite call sites |
| `AGENTSAM_SDK_TOKEN` / `AGENTSAM_SDK_KEY` | `AGENTSAM_API_KEY` | retired docs | yes | deprecated | docs scrub only |
| `AGENTSAM_BRIDGE_KEY` | same | Existing AgentSam bridge slot | yes | machine/service_credential / canonical | `brk_*`, `agsc_*`, or existing Worker secret by process context; never alias to account key |
| `EXECOS_KEY` | `AGENTSAM_BRIDGE_KEY` | IAM worker envs | yes | compatibility_alias | dual-read then single |
| `IAM_OAUTH_ISSUER` | same | Identity protocol | no | application_config / canonical | preferred issuer |
| `IAM_ORIGIN` | `IAM_OAUTH_ISSUER` | Identity | no | compatibility_alias | fallback only |
| `IAM_CLIENT_ID` | same | Identity OAuth client | no* | browser_safe | minted at install/build |
| `IAM_CLIENT_SECRET` | same | Identity OAuth client | yes | server_secret | wrangler secret / vault |
| `CLOUDFLARE_API_TOKEN` | same | Cloudflare | yes | user/machine credential | product: OAuth Connection first |
| `CLOUDFLARE_ACCOUNT_ID` | same | Cloudflare | no | application_config | discover via whoami when possible |
| `CLOUDFLARE_OAUTH_CLIENT_ID` | same | Identity CF login | no* | browser_safe | Connections + login |
| `CLOUDFLARE_OAUTH_CLIENT_SECRET` | same | Identity CF login | yes | server_secret | optional for PKCE-only |
| `GITHUB_TOKEN` / `GH_TOKEN` | prefer `gh` keyring / GitHub App | GitHub | yes | provider_native | unset stale shell tokens |
| `GITHUB_CLIENT_ID` / `SECRET` | same | Identity login | mixed | OAuth app | BYOK login lane |
| `GOOGLE_CLIENT_ID` / `SECRET` | same | Identity login | mixed | OAuth app | BYOK login lane |
| `GEMINI_API_KEY` | same | Google AI | yes | user_credential | vault |
| `GOOGLE_API_KEY` / `GOOGLE_AI_API_KEY` / `GOOGLE_KEY` | `GEMINI_API_KEY` | drift | yes | compatibility_alias | dual-read in resolver |
| `OPENAI_API_KEY` | same | OpenAI | yes | user_credential | vault |
| `ANTHROPIC_API_KEY` | same | Anthropic | yes | user_credential | vault |
| `CURSOR_API_KEY` | same | Cursor | yes | user_credential | vault |
| `XAI_API_KEY` | same | xAI | yes | user_credential | optional |
| `GCP_PROJECT_ID` / `GCP_ZONE` / `GCP_VM_NAME` | same | ops / Connections | no | application_config | prefer discovery over hardcode |

| `APPLE_DEVELOPMENT_TEAM` | same | Apple Developer | no | application_config / canonical | GitHub variable / shell; 10-char Team ID, never hardcode |
| `APPLE_SIGNING_IDENTITY` | same | Apple Developer ID | no | application_config / canonical | GitHub variable / keychain identity name |
| `APPLE_DISTRIBUTION_CERT_P12_BASE64` | same | Apple distribution signing | yes | machine_credential / canonical | GitHub Environment secret (`testflight`/`desktop-release`) only |
| `APPLE_DISTRIBUTION_CERT_PASSWORD` | same | Apple distribution signing | yes | machine_credential / canonical | GitHub Environment secret only |
| `APPLE_PROVISIONING_PROFILE_BASE64` | same | Apple provisioning | yes | machine_credential / canonical | GitHub Environment secret only |
| `APPLE_APNS_KEY_ID` | same | Apple Push Notification service | no | application_config / canonical | GitHub variable; one team auth key, no per-notification keys |
| `APPLE_APNS_AUTH_KEY_P8_BASE64` | same | Apple Push Notification service | yes | server_secret / canonical | Vault + GitHub Environment secret when CI needs it |
| `APPLE_APP_STORE_CONNECT_API_KEY_ID` | same | App Store Connect API | no | application_config / canonical | GitHub variable |
| `APPLE_APP_STORE_CONNECT_API_ISSUER_ID` | same | App Store Connect API | no | application_config / canonical | GitHub variable |
| `APPLE_APP_STORE_CONNECT_API_KEY_PATH` | same | App Store Connect API | no | application_config / canonical | Local path only; key file stays in vault |
| `APPLE_APP_STORE_CONNECT_API_KEY_P8_BASE64` | same | App Store Connect API | yes | machine_credential / canonical | GitHub Environment secret only |
| `TAURI_SIGNING_PRIVATE_KEY` | same | Tauri updater signing | yes | machine_credential / canonical | GitHub Environment secret (`desktop-release`) only |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | same | Stripe marketplace/billing | yes | server_secret / canonical | Worker secret / vault; GitHub only if a deploy job injects |
| `GITHUB_APP_PRIVATE_KEY_PEM_BASE64` | same | GitHub App marketplace/auth | yes | server_secret / canonical | Vault / Worker secret; GitHub Environment secret only for CI use |

\*OAuth client IDs are public-by-design; still do not log them next to secrets.

---

## Storage expectations

| Credential | Expected storage |
| --- | --- |
| `AGENTSAM_API_KEY` | That user's OS keychain / encrypted AgentSam vault via `agentsam api-key create --store keychain`; loaded by `source ~/.agentsam/load-agent-env.sh` |
| `IAM_CLIENT_ID` / `IAM_OAUTH_ISSUER` | Existing IAM client configuration for the selected installation; not a user credential and not shared as a secret |
| `AGENTSAM_BRIDGE_KEY` | Existing bridge slot in its owning process: SDK `brk_*` credential store, ExecOS `~/.execos/profiles/<instance_id>.env` `agsc_*` connection secret, or existing Worker secret |
| Provider API keys | Encrypted vault + OS keychain (`agentsam providers` / `agentsam env`) |
| OAuth client secrets | Wrangler secrets / vault — never frontend bundles |
| `gcloud` user session | Provider-owned gcloud/ADC tokens or explicitly selected AgentSam GCP OAuth connection; distinct authority stores |
| `gh` | macOS keyring (`gh auth`) |
| Compat plaintext | `~/.agentsam/env.d/*.env` only via `agentsam env export` — opt-in per-user fallback under **their** home |

### macOS Keychain prompt

AgentSam uses the **macOS Keychain** (Keychain Access / Security framework), not a separate “keychainos.” When a credential is stored with `--store keychain`, later reads may prompt for your Mac login password or Touch ID depending on the item’s ACL.

Useful flows:

```bash
agentsam api-key create --name "$(hostname)" --store keychain
agentsam providers   # interactive vault/keychain setup
eval "$(agentsam env shell --profile default)"
```

If nothing prompts, the item may already be unlocked for this login session, or the value is still coming from process environment (ambient `export`). Prefer keychain/vault over shell exports for the customer path.

---

## Failure → next-step protocol (product law)

When auth/capability fails, AgentSam must not stop at “denied.” Mirror gcloud’s deterministic help:

1. **What failed** (provider, operation, reason code)
2. **What is configured** (names only — never values)
3. **Exact next command** (`agentsam login`, `agentsam providers`, `gcloud auth login`, …)
4. **Optional browser path** — “Press Enter to open …” for OAuth/consent/scopes
5. **Cheatsheet link** — `agentsam cheat-sheet` / docs URL

Existing CLI surface (verify availability with the command catalog):

```text
agentsam                  top-level groups (gcloud-like)
agentsam cheat-sheet      common flows
agentsam credentials audit [--json --names-only --verify --drift]
agentsam connections      provider connections (CF / GH / GCP / local)
agentsam compute          GCP/VM helpers (wrap gcloud safely)
agentsam billing          cost/billing discovery (not --billing-project)
```

`--billing-project` on gcloud is **API quota/billing attribution for that CLI call**, not a cost dashboard. Cost monitoring is `gcloud billing` / Cloud Console Billing — AgentSam should wrap *that*, not overclaim `--billing-project`.

---

## Related audits

Local machine audits (not committed; may contain fingerprint metadata):

- `~/.agentsam/audits/AUTH-ENV-AUDIT-2026-09-25.md`

### Apple / marketplace / CI naming rule

Names are **environment-free**: no `_PRODUCTION`, `_PROD`, `_STAGING`, or `_DEV` suffixes. Environment separation is by store and scope — Worker secrets vs shell, and GitHub Environments (`pypi`, `testflight`, `desktop-release`) with required reviewers — never by renaming the key. Non-secret identifiers (Team ID, Key IDs, Issuer ID, client IDs, bundle IDs) are GitHub **variables**; private material (`.p12`, `.p8`, provisioning profiles, client/webhook secrets) is GitHub Environment **secrets**, base64-encoded when it is a file. Runtime marketplace/OAuth secrets live in the server vault / Worker secrets, not GitHub, unless a deployment job must inject them. Prefer OIDC/trusted publishing over long-lived publish tokens. One APNs auth key serves the whole Apple team (sandbox + production, all apps); device tokens are per-device data, not keys.
