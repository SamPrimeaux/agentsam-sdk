# AgentSam identity and credential contract

AgentSam has one account authority and two existing credential registries. The SDK defines the portable contract; the host owns issuance, hashing, storage, revocation, and authorization.

## Ownership and actor identity

- `accounts.id` is the canonical owner of projects, machine instances, connections, and API credentials.
- The authenticated human/agent user is the actor. `minted_by` records who issued a credential; it is not the resource owner.
- Workspace, repository, hostname, machine label, and provider connection names are not substitutes for `accounts.id`.

- `teams.account_id` owns a team. `team_members` binds an actual `auth_users.id` to the same account and team through composite foreign keys to `account_memberships` and `teams`.
- Team roles and account roles remain distinct. A request must verify the active account membership, active team membership and active team, then evaluate the resource-specific capability and approval policy. A team row or a cached count alone does not authorize an operation.
- Removing an account membership deletes its team memberships; changing a membership to inactive must deny execution at the consumer. External provider group IDs and login preferences are never ownership or privilege grants. The retired group-derived privilege hint is not an authorization mechanism.

### Issuer, consent and deployment boundaries

- Identity signing keys are issuer-owned, not plugin-owned. Use protected, deployment-configured Identity/Vault storage; a plugin must not introduce its own signing authority or product-specific secrets merely for convenience.
- Consent binds issuer, actor, account, session, resource, client and exact permissions, expires and is consumed atomically. Missing/disabled security configuration for an owned resource fails closed, never to a legacy authorization path.
- Independent deployments must not share private signing material or Vault roots by default. Provision idempotently, rotate explicitly and retain prior public verification keys for the token/cache lifetime.

## Sign-in providers

- The selected AgentSam installation issues every account session. Google, GitHub and Inner Animal Media are providers that prove identity to it; CLI login with any of them uses the same PKCE native handoff.
- A direct grant from an external issuer is only for that issuer's own resources (for example `agentsam mcp connect`). CLI platform OAuth sessions stored by earlier releases still refresh and revoke at their issuer.

### Sign in with ChatGPT on the AgentSam website

The OpenAI website integration requests `openid email profile` using Authorization Code with S256 PKCE and `client_secret_basic`. Set `OPENAI_CLIENT_ID` and `OPENAI_REDIRECT_URI` to the registered values for the host and install `AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET` as a server-side Worker secret. On AgentSam production the registered callback ends in `/api/oauth/openai/callback`. The login and signup pages enable the button when the server has the matching configuration.

A verified issuer, client ID and subject identify the linked AgentSam account. A first sign-in requires an OpenAI-verified email. Linking by email also requires prior verification on the existing AgentSam account. AgentSam issues its own browser session after validation and discards the OpenAI tokens.

## Application session lifecycle

- Better Auth's client refresh manager schedules focus/reconnect, periodic checks and cross-window invalidation for Studio web and the desktop webview. It schedules reads only: the existing IAM `/api/auth/me` and native identity bridge remain authoritative. No new account or session registry is created. Standalone preview compatibility retains its own explicitly selected host; an IAM 401 or outage never selects it.
- A successful web, desktop or CLI Studio logout revokes the presented `auth_sessions` session through `POST /api/auth/logout`. Native storage is cleared only after the authority confirms logout; failed revocation remains retriable.
- First-party CLI platform OAuth logout uses the originally stored issuer and client with `POST /api/oauth/revoke` to revoke the presented refresh/access token family. The IAM issuer owns that endpoint. Failed revocation leaves the local credential intact; `--local-only` is an explicit local discard, not server revocation.
- None of these session operations revoke provider integrations, API keys, remote device pairings or unrelated login sessions.

## Existing credential registries

| Existing registry | Credential | Authority |
| --- | --- | --- |
| `agentsam_api_credentials` | `aak_*` | Delegated account authority (`authority_type='delegated'`, `subject_type='account'`, `subject_id=accounts.id`) |
| `agentsam_api_credentials` | `brk_*` | Explicit service authority (`authority_type='service'`) bound to an account, repository, machine instance, or machine connection, with explicit active scopes |
| `terminal_connection_credentials` | `agsc_*` secret; `tcc_*` row ID | Existing per-terminal-connection authentication. The secret is stored as a hash and is not an account API key. |

`agentsam_api_credentials` is the provisioning authority for account and service API credentials. Its `credential_hash` is the verifier; raw keys are returned once only. `scopes_json`, `authority_type`, `client_type`, `subject_type`, and `subject_id` are enforced at the host. Resource-bound service credentials must not become account-wide credentials.

`terminal_connection_credentials` remains the existing terminal enrollment/rotation/revocation lifecycle. It is not replaced by another table or environment variable.

## Existing environment names — no additional namespaces

| Existing name | Meaning in its existing execution context |
| --- | --- |
| `AGENTSAM_API_KEY` | `aak_*` delegated account credential used by CLI/SDK clients. |
| `AGENTSAM_BRIDGE_KEY` | Existing bridge slot. A CLI/service caller uses a `brk_*` service credential; an enrolled ExecOS connection profile uses its `agsc_*` connection credential; the Worker environment retains its existing platform-to-platform bridge secret for trusted Worker calls. These are separate processes and existing verification paths, not interchangeable tokens. |
| `IAM_OAUTH_ISSUER` | Canonical IAM issuer for browser OAuth and platform account context. |
| `IAM_ORIGIN` | Compatibility fallback for `IAM_OAUTH_ISSUER`. |
| `IAM_CLIENT_ID` / `IAM_CLIENT_SECRET` | OAuth client configuration; the secret stays server-side. |

Do not add a second terminal-key variable or a second Worker-bridge secret variable. Do not move the existing terminal connection credential into `agentsam_api_credentials`, and do not treat a static Worker bridge secret as a user or machine account credential.

## Request and provisioning paths

### Account and service API credentials

```text
agentsam api-key create/list/rotate/revoke
  -> interactive browser session
  -> selected AgentSam app host (/api/vault/credentials)
  -> agentsam_api_credentials
  -> hashed verifier + account_id + authority_type + client_type
     + subject_type + subject_id + scopes_json + expiry/revocation
```

Credential administration requires an interactive account session. A credential does not mint or revoke itself. Account keys default to the AgentSam account keychain/vault slot. Service keys are displayed once by default so creating one does not silently replace the single existing bridge slot; `--store keychain` or `--store vault` explicitly places a `brk_*` key in that existing slot. Neither credential is stored in `user_secrets` as a third-party provider API key.

### Machine registration and pairing

```text
agentsam rc machines create/list/update/rotate/revoke/remove
  -> selected AgentSam app host (/api/machines)
  -> accounts.id ownership + terminal.read / terminal.manage
  -> terminal_instances + terminal_connections + terminal_enrollment_tokens
  -> one-time agsm-* pairing code

agentsam runtime connect --server <AgentSam-host> --code <pairing-code>
  -> redeem the one-time code on the target machine
  -> existing terminal_connection_credentials (agsc_* secret; tcc_* row)
  -> existing agentsamd runtime registration and health lifecycle
```

Browser sessions and delegated `aak_*` account keys can manage account-owned machines. A `brk_*` service key can manage only the account/resource named by its subject and scopes. `terminal.manage` includes the ability to read the managed connection; `terminal.read` alone cannot mutate it.

`agentsam rc` is AgentSam Remote Control's machine registry/pairing client. `agentsam terminal` remains the separate ExecOS terminal identity/enrollment surface. ExecOS is not AgentSam RC.

## Service registry

`agentsam_service_registry` contains `agentsam` as a first-party `platform` service. It is not an AI model provider and must not be exposed as a `user_secrets` provider-key target. The legacy `inneranimalmedia` service row is retained as an alias for existing records; `agentsam` is the canonical service name for new AgentSam credentials.

## Platform issuer vs app host

- `/api/sdk/context` is account/token context and belongs to the configured IAM platform issuer.
- `/api/vault/credentials` and `/api/machines` are app-host routes and must use the selected AgentSam app host (the browser session's `host_origin`, or the app manifest/explicit host when using an account key).
- Do not send app-host routes to `IAM_OAUTH_ISSUER`, and do not use an app-host `/api/auth/me` user ID as `accounts.id`.

## Provider credentials

External provider credentials (OpenAI, Anthropic, Google, Cloudflare, GitHub, etc.) remain separate provider connections/vault entries. They are not AgentSam account credentials and must not be written to `agentsam_api_credentials`.

## Retired contracts

The retired `AGENTSAM_SDK_KEY`, `AGENTSAM_SDK_TOKEN`, `sdk_*` bearer, and `agentsam_sdk_tokens` account-auth contract is not read by the current SDK. Existing `AGENTSAM_API_KEY`, `AGENTSAM_BRIDGE_KEY`, and terminal connection lifecycle names remain in place.

## CLI authority roles and capability evidence

The account API key is one reusable account credential (the `aak_`
prefix is its format, not a second credential). Browser sessions and
service credentials retain their separate roles. Compatibility account
requests retain their existing resolution order; operations that require
a specific role select it explicitly. Inspection never requires unsetting
another valid credential.

```sh
agentsam whoami --authority api-key
agentsam whoami --authority session
agentsam api-key scopes --authority api-key --json
agentsam credentials audit
agentsam credentials audit --no-network --names-only
agentsam capabilities --account
```

Read-only scope discovery uses the authenticated app-host SDK context
with `include=capabilities`. The active catalog and the current credential's
scopes are distinct; neither proves resource access, handler readiness or
permission to execute an operation. Account-wide provider metadata is
reported as recorded installation/grant state, not a live provider grant
or an automatic permission decision. Never return grant ciphertext,
secret references, or raw credentials.

Minting/rotation/revocation retain the interactive administration boundary.
For a service credential, select its actual subject and explicit supported
scopes. The shorthand uses the existing issuance implementation:

```sh
agentsam api-key bridge --scope health.diagnostics.read --store keychain --activate
source ~/.agentsam/load-agent-env.sh
```

The bridge key is optional for account CLI work and is not a machine
enrollment token. Inspect its subject-specific authorization at the
consumer; presence is not verification.

`AgentSamClient.inspectContext()` uses the same shared observation
collector as whoami and the account capability view. The portable
declaration inventory remains available through the existing capabilities
commands; operation authorization remains checked at execution.
Credential audit defaults to read-only probes and reports skipped,
failed and unverified coverage rather than declaring a clean audit.

### Hosted provider authority

The selected AgentSam account's existing provider connections and vault are
the primary CLI provider plane. Native GitHub, Google Cloud, Wrangler, and
machine environment credentials remain independent; they cannot override the
account settings or silently repair a denied hosted operation.

```sh
agentsam credentials audit
agentsam credentials audit --local
agentsam cloudflare status --json
agentsam cloudflare capabilities --json
agentsam cloudflare accounts --json
agentsam cloudflare resources --json
agentsam cloudflare status --local
```

The Cloudflare offerable permission catalog is not the grant. Match the
selected connection and the granted scopes, and verify specific operations
through the hosted provider routes. Unwired semantic command families must
fail explicitly or use a deliberately selected machine-local mode; they must
not quietly consume ambient provider keys.

The SDK context provides account-owned installation, OAuth grant, vault,
sign-in link and cloud connection metadata. With explicit provider probing,
it reuses GitHub's repository-read service and Google Cloud's OAuth resolver
to verify bounded reads. A login identity link or stored credential is not a
provider resource grant. Scope and health observations never elevate a
credential or replace execution-time authorization. This is a discovery
projection, not a new credential store or authorization system.
