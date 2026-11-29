# ADR-0013: Local Studio Identity and Provider Grant Ownership

**Status:** Accepted
**Date:** 2026-11-29

**Implementation status:** In progress. Acceptance records the architectural decision; it does not assert that every identity, OAuth, migration, or deployment task is complete.

## Context

Local Studio is a separately distributable AgentSam application. It must be independently deployable and must own its authentication and external-provider connection flows through its own Worker, identity authority, OAuth clients, callbacks, and token storage.

The reusable packages/identity work is moving identity core, account/session contracts, provider adapters, recovery, and host adapters out of the original IAM application. Recent local branch work includes Local Studio provider-grant isolation (#900), provider connection/recovery records (#904), provider-grant owner/client scoping (#907), and separation of the native Google Desktop identity client from the Google Cloud CLI client (1b47eb348).

The current identity package documentation still describes IAM-minted OAuth credentials as the default and OAuth authorize/callback extraction as future work. That is not an acceptable permanent dependency for standalone Local Studio.

There are also three different credential directions that must remain distinct:

1. External providers issue credentials to AgentSam (Google, GitHub, Cloudflare, and others).
2. AgentSam issues OAuth credentials to applications and clients.
3. External MCP/plugin providers issue grants authorizing AgentSam to invoke their remote tools.

They may share identity and encryption infrastructure, but they do not share one grant lifecycle or one authorization meaning.

## Decision

### 1. Local Studio owns its application identity authority

A standalone Local Studio deployment owns its issuer/host configuration, login and session authority, recovery flow, OAuth client registrations, callback routes, provider connection persistence, refresh/revocation lifecycle, and required secrets.

The Local Studio runtime must not require an InnerAnimalMedia hostname, IAM OAuth issuer, IAM service binding, IAM API key, or IAM database to authenticate its own users or connect external providers. This deployment and identity independence does not create a separate data environment: when the user selects the same account/workspace, Local Studio must connect directly to the same canonical remote D1, R2, registry, and application resources used by AgentSam Desktop, CLI, and hosted Work.

The reusable identity package provides portable contracts and core behavior. A host adapter supplies that deployment's persistence and transport. InnerAnimalMedia may consume the same package and may be offered as an optional federation/sign-in integration, but it is not the runtime authority for a standalone Local Studio installation.

### 2. Provider sign-in and provider resource authorization are different grants

Signing in with Google or Cloudflare establishes an identity with that provider. Authorizing Google Drive, Gmail, Cloudflare D1, R2, or another provider resource grants capabilities to AgentSam. These flows must remain separately named, scoped, consented, and revocable.

A user must not need to grant resource-management permissions merely to sign in or use an application hosted by AgentSam.

### 3. OAuth clients and provider grants are owner-scoped

A provider grant records the owning AgentSam application and the OAuth client/flow that obtained it. Local Studio, the native AgentSam Desktop sign-in flow, Google Cloud CLI authentication, and a web provider-connection flow are distinct clients or credential contexts. They must not accidentally consume one another's credentials.

Owner and client provenance must be enforced when selecting, refreshing, revoking, and using a grant. The persistence key and uniqueness rules must match the intended grant cardinality; if multiple clients under one owner may hold independent grants for the same provider/account, the schema must preserve that distinction rather than merely recording a client label.

### 4. Keep the three OAuth credential families separate

| Credential family | Purpose | Canonical persistence boundary |
| --- | --- | --- |
| Provider-issued OAuth tokens | AgentSam connects to Google, GitHub, Cloudflare, etc. | user_oauth_tokens or the owning host's provider-connection store |
| AgentSam-issued OAuth tokens | AgentSam authorization server issues tokens to its own clients | AgentSam OAuth authorization/access/refresh-token store, including oauth_refresh_tokens |
| Remote MCP/plugin OAuth grants | AgentSam is authorized by a third-party MCP/plugin provider | Plugin OAuth state and grant store, including agentsam_plugin_oauth_grants |

These stores must not be collapsed into one generic OAuth table. A provider refresh token is not an AgentSam-issued refresh token, and neither is an MCP plugin grant.

### 5. Secrets remain in the owning host's secure credential boundary

OAuth client secrets, access tokens, and refresh tokens must remain in server-side secret storage/Vault or an explicitly authorized OS credential store. They must not be embedded in browser bundles, published SDK packages, .agentsam/config.json, application manifests, or ordinary project files.

Project configuration may name a client profile or connection reference, but the owning host resolves the actual secret and enforces account ownership.

### 6. Identity, authorization, and runtime capability remain separate

Identity answers who the authenticated principal is. Authorization answers which grants that principal holds. The application/runtime decides which capabilities it exposes and executes.

A valid session is not blanket permission to access Cloudflare, Google, GitHub, a terminal, a database, or a plugin. Resource operations must check the relevant capability grant at execution time.

## Consequences

- The standalone Local Studio path must complete its own OAuth authorize/callback and provider-token lifecycle rather than defaulting to IAM-issued client credentials.
- The identity package must keep host-specific persistence and routing behind adapters; IAM compatibility is optional and explicit.
- Local Studio's provider tokens must be scoped to the Local Studio owner and correct OAuth client/flow.
- Native AgentSam Desktop account sign-in must remain distinct from Google Cloud CLI authentication and from web provider connections.
- The user_oauth_tokens owner/client migration must preserve encrypted token material and legacy ownership provenance. Its uniqueness key must be reviewed against the required client-level grant cardinality before treating owner/client isolation as complete.
- Tests must cover independent deployment, issuer and callback ownership, return_to validation, owner/client isolation, account isolation, refresh/revocation, and the separation of Google Desktop and Cloud CLI credentials.
- Optional InnerAnimalMedia federation can be added without making it a dependency of Local Studio.
- Local Studio's independent identity and provider-token storage must resolve to the same remote account/workspace resource identities as the other AgentSam surfaces when authorized; independent credentials do not imply duplicated or isolated application data.

## Implementation gaps observed on 2026-11-29

- The current identity package README still documents IAM-minted OAuth credentials as its default and says authorize/callback extraction is future work.
- The customer-facing identity client login/session methods are documented as alpha stubs pending a host Identity Service adapter.
- Recent owner/client migration work records oauth_client_id; the uniqueness key must be checked to ensure it supports the required number of independent grants per owner/provider/account.
- The recent OAuth and Desktop identity branches contain additional work and uncommitted changes. Those worktrees must be preserved and reconciled independently; this ADR does not authorize discarding or merging them.
- No standalone-deployment claim should be made until a Local Studio deployment can complete sign-in and provider connect/refresh/revoke without IAM runtime dependencies.

## Rejected alternatives

- Making IAM the mandatory issuer or token broker for Local Studio.
- Requiring an InnerAnimalMedia hostname, service binding, or secret for standalone Local Studio.
- Sharing one Google OAuth client or credential cache across Desktop sign-in, Cloud CLI, and web provider connections.
- Treating provider sign-in as permission to access provider resources.
- Storing provider tokens, AgentSam OAuth refresh tokens, and remote MCP plugin grants in one undifferentiated store.
- Treating authentication as blanket authorization for runtime capabilities.

## References

- Application contract: ../architecture/AGENTSAM_APPLICATION_CONTRACT.md
- Local Studio Cloudflare OAuth architecture: ../architecture/LOCAL_STUDIO_CLOUDFLARE_OAUTH.md
- Identity package: ../../packages/identity/README.md
- Google Cloud OAuth setup contract: ../contracts/google-cloud-oauth-setup.md
