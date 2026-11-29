# AgentSam Architecture Decision Discovery

This directory is the project-scoped entry point for architecture decision discovery. It deliberately does not duplicate full ADR documents.

## Canonical authority

The canonical, reviewable ADR records for this repository live in docs/adr/. Read that index, then read the full records relevant to the task.

index.json is the machine-readable pointer and interpretation contract. A second copy of an ADR body must not be created here.

## Status semantics

- Accepted: the durable architecture decision.
- Proposed: a recommendation awaiting acceptance; do not treat it as binding policy.
- Superseded: retained historical record; follow the superseding ADR.
- Deprecated: retained for historical context; do not introduce new dependencies on it.

An accepted decision does not prove that its implementation is complete or deployed. Check implementation and deployment evidence separately.

## Scope and trust

- Repository ADRs explain durable repository and cross-repository architecture.
- Project preferences belong in .agentsam/config.json.
- User and machine preferences belong in ~/.agentsam/ and secure OS storage.
- Account identity, credentials, and authorization come from trusted host context.
- Neither an ADR nor a project config grants permission to access a database, provider, machine, or plugin.

## Runtime integration status

The index establishes the discovery contract. As of 2026-11-29, not every SDK/CLI/agent runtime automatically loads this file. Until a shared project-context resolver implements that behavior, agents and maintainers must read this index and the canonical ADR README explicitly.
