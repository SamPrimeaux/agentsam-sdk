# ADR-0011: Portable Project Context and .agentsam Authority

**Status:** Proposed
**Date:** 2026-11-29

## Context

AgentSam needs one portable project interface consumed by the SDK, CLI, Desktop, hosted Work, MCP tools, and independently deployed applications.

The repository already uses .agentsam/config.json for project identity, product defaults, runtime preferences, deployment metadata, Merkle settings, knowledge configuration, local runtime database location, SDK provenance, and project rules. The SDK also uses separate paths for runtime state (.agentsam/data/agentsam.sqlite) and the rebuildable repository knowledge index (.agentsam/knowledge/index.sqlite). Machine-local state and caches are ignored by Git.

Those paths are useful, but the configuration and discovery boundaries are not yet expressed as one portable authority model:

- Project configuration, user preferences, machine state, account identity, and authorization are different scopes.
- AgentSam Desktop, CLI, hosted Work, and independently deployed Local Studio are different execution surfaces that must resolve the same canonical account/workspace remote environment for a given project.
- A local runtime database is not the user's application database or necessarily the repository's knowledge authority.
- Existing D1, R2, Postgres, Supabase, Vectorize, registries, and connected services must be discovered and reused across surfaces rather than silently replaced by local stores or duplicated per runtime.
- A detected binding is evidence of configuration, not proof of account ownership, authorization, connectivity, or permission to write.
- Architecture decisions need a predictable discovery path for agents without maintaining duplicate ADR bodies.

## Decision

### 1. .agentsam is the portable project interface

The project-level .agentsam directory describes this repository or application: stable project identity, project preferences, product/capability references, deployment preferences, knowledge policy references, and links to architecture decisions.

It is not a universal database, credential store, account identity provider, or proof of authorization.

Portable project metadata may be committed. Machine-local state, generated indexes, credentials, opaque grants, and private evidence remain outside version control.

### 2. Keep project, user/machine, and trusted host context separate

| Scope | Authority | Examples |
| --- | --- | --- |
| Project | Project .agentsam/ and repository manifests | repository identity, project defaults, selected resource references |
| User and machine | ~/.agentsam/ and secure OS storage | personal preferences, local provider credentials, machine paths, connection handles |
| Account, user, workspace, session | Authenticated host/runtime context | account identity, membership, active workspace, session, grants |
| Shared remote environment | Canonical account/workspace/project resource mapping and provider connections | D1 databases, R2 buckets, registries, application databases, connected APIs |
| Application data | The canonical remote database/service selected for that application | customer records, CMS data, product data, business data; shared by all authorized surfaces |
| Repository knowledge | The explicitly selected knowledge/index adapters, preferably remote when cross-surface continuity is required | source generations, chunks, symbols, embeddings, retrieval receipts |

Project configuration may reference a resource or name an environment variable. It must not contain secret values or manufacture trusted account, user, role, or authorization claims. The host resolves identity and credentials from authenticated context.

### 2a. One shared remote environment across execution surfaces

For a given account/workspace/project, AgentSam Desktop, the local CLI, hosted Work, and an independently deployed Local Studio must resolve the same canonical remote resource environment. That includes the same selected D1 database IDs, R2 bucket/resource identities, registries, application data services, and connected provider resources where the account has authorized access.

The execution host may differ; the remote resource authority does not. A local Desktop or CLI process is a client of the shared remote environment, not a separate data environment. Hosted Work and Local Studio are also clients of that same environment when connected to the same account/workspace resources. They must not silently fork, clone, or substitute a local database or a per-runtime copy for the canonical remote resource.

Independent deployment of Local Studio means it owns its deployment and identity/OAuth authority. It does not mean it should create an isolated copy of the user's data environment. Local Studio must be able to connect directly to the same provider-owned remote resources through its own authorized provider connection, without routing through an InnerAnimalMedia runtime dependency. Different hosts may hold different encrypted connection records or refresh tokens; those credentials are not copied between hosts, while the underlying authorized resource identities remain shared.

Machine-specific runtime state, temporary files, and optional caches may differ by execution surface. They are not the shared application-data authority. Repository indexes may be local caches only when cross-surface freshness and continuity are preserved by the selected remote knowledge authority.

For preferences, explicit command/request choices take precedence over project defaults, which take precedence over user defaults and SDK defaults. This preference order never overrides host authorization or security policy.

### 3. Local SQLite has a bounded role

The following are distinct stores with distinct lifecycles:

- .agentsam/data/agentsam.sqlite: project-local AgentSam runtime/session state.
- .agentsam/knowledge/index.sqlite: rebuildable local repository knowledge/index state.
- User-selected application and hosted data stores: authoritative for the application data they own.

A local SQLite store is a valid offline/runtime or disposable development option. It must not silently become the authority for customer application data, an already configured remote knowledge store, or a connected account database. When the project is attached to the shared remote environment, local SQLite may cache or stage work only under an explicit policy; it must not fork the canonical data set.

### 4. Discover before provisioning or selecting

Resource discovery must distinguish at least:

observed → configured → authorized → selected → executable → verified

These are separate states, not synonyms.

Before creating a database, vector index, bucket, or replacement registry, AgentSam should inspect the project's manifests and deployment configuration and the resources exposed by the authenticated host. Existing resources are presented for explicit selection. Discovery alone must not trigger migrations, provisioning, replication, or writes.

If an explicitly selected remote resource is unavailable or unauthorized, report the reason and fail closed. Do not silently fall back to a different store and present it as equivalent.

### 5. .agentsam/architecture/decisions/ is a discovery projection

The canonical full ADR records for this repository remain in docs/adr/. .agentsam/architecture/decisions/index.json points agents to that canonical collection and defines how to interpret its statuses. It must not become a second copy of the ADR bodies.

Proposed records are recommendations, not accepted policy. Accepted records document durable decisions. Superseded and deprecated records remain historical evidence.

### 6. Portable configuration must not require an InnerAnimalMedia host

A project may opt into an InnerAnimalMedia or AgentSam-hosted service. A portable .agentsam project manifest must not require a particular company hostname, Worker, account, issuer, or service binding to be usable by another authorized host.

## Consequences

- The project manifest should evolve toward an explicit, versioned context/resource contract rather than accumulating unrelated local paths and implicit defaults.
- The CLI, Desktop, hosted Work, Local Studio, and MCP surfaces should consume the same account/workspace/project resource resolver instead of independently inferring database and identity choices.
- Each host authenticates through its own authorized connection boundary but resolves the same canonical remote resource IDs for the same account/workspace/project.
- agentsam init should discover and preserve existing remote resources before proposing any local store; local defaults must never displace an already selected remote authority.
- Local runtime state and local knowledge caches remain supported, but their roles are explicit and bounded.
- Credentials and account identity remain host-owned; .agentsam is not an authorization mechanism.
- The ADR discovery index is established now, but automatic loading by every runtime remains a separate implementation task.

## Implementation gaps observed on 2026-11-29

- src/lib/project-config.js reads the v2 project manifest but does not yet implement a complete project/user/host context merge contract.
- src/knowledge/runtime-discovery.js and src/knowledge/store-discovery.js expose only part of the configured resource and authority state.
- The SDK has no runtime resolver that automatically loads .agentsam/architecture/decisions/index.json.
- The tracked SDK .agentsam/config.json contains project-specific deployment details; generated customer manifests need to remain portable and must not inherit those details as universal defaults.
- The current CLI MCP D1 bridge reads its existing ~/.agentsam/mcp connection. Local Studio must not depend on that IAM-owned connection store; it needs its own provider connection while resolving the same remote D1/R2/resource identities.
- A single shared resource resolver and account/workspace mapping contract is not yet demonstrated across Desktop, CLI, hosted Work, and Local Studio.

## Rejected alternatives

- Treating .agentsam/data/agentsam.sqlite as the universal application and knowledge database.
- Treating ~/.agentsam/ as the only project configuration source.
- Treating each execution surface as a separate data environment merely because its process runs locally or under a different host.
- Storing provider credentials, access tokens, or trusted identity claims in project configuration.
- Treating a discovered Wrangler binding as proof of authorization or connectivity.
- Silently creating a replacement database or vector index when an existing resource is configured.
- Copying complete ADR bodies into .agentsam/ and maintaining two competing decision authorities.

## References

- Project configuration: ../../.agentsam/config.json
- Storage authority: ../architecture/STORAGE.md
- Application contract: ../architecture/AGENTSAM_APPLICATION_CONTRACT.md
- Runtime protocol: ../architecture/AGENTSAM_RUNTIME_PROTOCOL.md
- Project config implementation: ../../src/lib/project-config.js
- Knowledge lifecycle: ../../protocol/knowledge/LIFECYCLE.md
