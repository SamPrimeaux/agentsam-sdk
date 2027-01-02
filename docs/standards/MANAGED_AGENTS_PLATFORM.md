# Managed AgentSam platform — ownership and migration boundaries

## Source of truth

`@inneranimalmedia/agentsam-contracts` owns portable environment and agent API contracts. Runtime protocol consumes its generated vocabulary, while transport, candidate selection and execution adapters remain in runtime-protocol. The generated compatibility JavaScript is not an independent implementation.

An environment type denotes who operates its compute:

- `none`: no execution filesystem, service-origin tools still possible.
- `agentsam_hosted`: AgentSam provisions and operates the environment; either GCP or Cloudflare compute can implement it.
- `self_hosted`: the caller operates the environment, including their own laptop, VM, container or private cloud.

Provider, substrate, lifecycle, adapter, transport, and verified capabilities are separate fields. SSH connects to a host; it does not make that host a container, and it does not decide the owner. An SSH route or existing provider connection may avoid installing the desktop app, but running tools still requires a compatible execution authority. A provider registered in metadata is not necessarily dispatchable.

## Credential authority

Both AgentSam API key kinds are API credentials, not terminal, OAuth or device credentials:

- `AGENTSAM_API_KEY`: delegated user/account API access.
- `AGENTSAM_BRIDGE_KEY`: noninteractive service/automation API access.
- an environment-connect grant: a separately issued, short-lived, narrowly scoped credential; not an API key or third-party provider secret.

Future user keys must be bound to the creating user and selected project, with membership rechecked. Future service keys must be bound to an explicit service-account principal and project, with role and scope ceilings. A resource restriction is a grant constraint, not an owner identity. The current registry stores delegated/service authority and resource subject types; do not silently assign an existing account key to an unrelated human or bot. Legacy bridge resource bindings are preserved until a verified migration and rollout.

## Live D1 structural audit (2027-01-01, schema-only/read-only)

| Existing authority | Intended reuse | Missing relationship |
|---|---|---|
| accounts, account_memberships | identity and membership | account types currently human, agent, system; no verified organization-type account separation |
| agentsam_projects | projects | project membership and agent/API-key bindings must be proven before enabling project-scoped API |
| agentsam_subagent_profile | reusable specialist definition | project ownership, immutable revision/config snapshot for durable session |
| agentsam_chat_sessions | conversation identity and persisted history | managed session settings, environment association and agent revision |
| agentsam_agent_run, agentsam_agent_run_event | execution/turn, event history | managed session association; do not add a second run engine |
| terminal_instances, terminal_connections | compute inventory/transport | provisioning owner, allocation and environment lifecycle distinct from connection health |
| agentsam_api_credentials | hash-only API credential, scopes, expiry, revocation and delegation | independent principal owner and project / purpose binding |
| user_secrets | encrypted credential authority, project_id and vault_id columns exist | first-class vault collection, attachment grants; no non-null vault_id rows observed |
| agentsam_artifacts | published outputs linked to session/run IDs | check project/session authorization on retrieval |

No production D1 writes, credential changes, deployment or table rebuild were performed. Do not drop the credential registry; preserve hashes, key IDs, revocation history and parent/rotation links. No new schema or scope grants until an approved additive migration and verification plan. The public route registry is a design contract, not a deployed API.


## Proposed API credential table replacement (review only)

The credential table should represent authentication (who holds this key), authorization (which project and explicit capabilities), and its lifecycle. Do not use client labels or a resource ID as the principal. The existing service prefix remains the noninteractive API key, not an executor key.

Source search found the three old embedding/file-limit columns only in migration 1450 and its legacy test fixture; the other max_files references are tool request/probe limits. A read-only aggregate over 24 live rows returned zero populated values for each of the three columns, zero resource-bound rows, zero delegated children and zero delegation roots, on 2027-01-01. Recheck at cutover and inventory external consumers before removing columns. Resource restrictions are real in the old verifier and must never be widened merely by dropping subject_type/subject_id. The delegation columns introduced in migration 1488 participate in active issuance, revocation, and agent-run checks; they must survive until equivalent behavior is verified.

Target shape, **not an executable migration**. Live schema confirms agentsam_projects(id, account_id) and auth_users(id), plus account_memberships(account_id, user_id). A unique parent index on agentsam_projects(account_id, id) permits an account/project composite FK. The proposed agentsam_service_accounts registry is missing: it needs an independently authorized service principal, lifecycle and unique parent key (account_id, project_id, id). Approve that design before writing migration SQL. The owner columns are mutually exclusive, making authority_type and default 'service' unnecessary. The owner selects the API credential family; a user key has the aak_ family, a service key has brk_. The verifier must enforce that relation, not trust a request's claimed owner type.

```sql
CREATE TABLE agentsam_api_credentials (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  project_id TEXT NOT NULL,
  user_id TEXT REFERENCES auth_users(id),
  service_account_id TEXT,
  credential_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  label TEXT NOT NULL,
  scopes_json TEXT NOT NULL CHECK (
    CASE WHEN json_valid(scopes_json) THEN
      json_type(scopes_json) = 'array' AND json_array_length(scopes_json) > 0
    ELSE 0 END
  ),
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at_unix INTEGER,
  revoked_at_unix INTEGER,
  last_used_at_unix INTEGER,
  minted_by TEXT NOT NULL,
  rotated_from TEXT REFERENCES agentsam_api_credentials(id),
  CHECK ((user_id IS NOT NULL) <> (service_account_id IS NOT NULL)),
  CHECK (expires_at_unix IS NULL OR expires_at_unix > created_at_unix),
  FOREIGN KEY (account_id, project_id)
    REFERENCES agentsam_projects(account_id, id),
  FOREIGN KEY (account_id, project_id, service_account_id)
    REFERENCES agentsam_service_accounts(account_id, project_id, id)
);
```

Use account membership plus project membership, active user or service-account state, and a key's scope intersection on every request. A nullable user ID indicates service ownership only when the service account is valid for the same project. Creator identity in minted_by records an authenticated audit actor; it does not grant authority. Use the existing capability registry for scopes and validate arrays/individual entries fail-closed. Expired or revoked keys never authorize. Status and client type are derived from lifetime and usage receipts; no client enumeration on issuance. Optional rate/spend/file limits belong in project policies or the relevant meter/tool; do not add a hard spend limit until it can be enforced. Store only hash and safe preview, and never copy plaintext into a new table.

Migration phases:
1. Inventory every verifier, issuer, SDK consumer and legacy resource/delegation reference, plus indexes, FKs and non-null counts; identify the canonical project and service principal membership model. Back up and validate restore.
2. Expand the existing table with approved, nullable owner/project bindings; do not default old keys to a project or service account. Backfill ONLY proven owner/membership relationships. Distinguish historic mint actor from owner. Existing resource-scoped/delegated rows retain their exact restrictions and existing IDs, hashes, expiry, revocation, and lineage. Map those restrictions into verified policy/grant records or issue replacement least-privilege keys; rotate or revoke ambiguous records rather than silently upgrading them.
3. Require explicit ownership and project for new issuance; update all readers/issuers/key manager and capability checks together. Verify parity, cross-project denial, expiry, revocation, removal from membership, delegation TTL/parent revocation, and old-resource isolation before switching authorization traffic.
4. Contract once legacy consumers are migrated and verification is green: create a replacement table, copy rows with verified owner/project and preserve history, check row counts and foreign keys, replace the table and rebuild indexes. No destructive live change without separate approval and a tested cutover/rollback plan.

Separate application APIs, service accounts, OAuth sessions, machine/executor enrollment and third-party vault credentials. Do not make another credential store for each key family.

## User flow

The AgentSam platform home is the Overview of /admin/settings/general, inside the existing settings shell. It offers AgentSam, agent creation, optional compute and optional developer API credentials; existing account, preferences, security and other settings controls remain accessible. /admin/home stays the existing Ecommerce home, with no change to route ownership or rendering. Organization dashboards must be scoped to a verified organization membership and project; do not alias a human account to an organization or use a global superadmin as a substitute.

## Implementation gates

- Reuse the account-scoped specialist registry and run spine; enforce project scope on every read and mutation.
- Create explicit credential owner/purpose and environment-attachment relationships, with migration tests and revoked/missing membership tests.
- Implement managed GCP and Cloudflare provider adapters with real allocation, leases, reconnect, expiry and cleanup; no dispatchable claim before end-to-end evidence.
- Implement session create/continue/cancel, items, replayable event streams and artifact retrieval using the existing session, run and artifact stores.
- Vault collections must reference encrypted user_secrets; broker hosted sandbox credentials outside the sandbox using exact host allowlists. Self-hosted credentials require a separate trusted broker.
- Register granular API scopes through the existing capability registry. An environment-connect grant may never authorize agent definition reads or inference.
- Route and SDK conformance across web, desktop, CLI and public API; publish only from validated synchronized main.
