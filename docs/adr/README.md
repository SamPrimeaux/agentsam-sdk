# Architecture Decision Records

Use ADRs for durable architecture, trust-boundary, authority, portability, and product-boundary decisions.

## Convention

- File names: ADR-NNNN-short-decision-name.md.
- Status values: Proposed, Accepted, Superseded, Deprecated.
- Prefer one coherent decision per ADR.
- Record context, the decision, consequences, invariants, and rejected alternatives.
- Do not rewrite accepted history to reflect a new decision. Add a new ADR and mark the old one superseded.
- Cross-repo decisions should use the same ADR number and title where practical.
- Numbering may have gaps in a repository when an earlier ADR primarily lives in another AgentSam repository.
- Use the complete filename as the stable record identifier, not the number alone.

## Current records

| Record | Status | Area |
| --- | --- | --- |
| ADR-0002-brand-campaign-plugin-boundaries.md | Accepted | Brand/Campaign ownership, composition, data authority, public MCP boundary |
| ADR-0003-copro-clean-room-product-architecture.md | Accepted | CoPro clean-room product and media-production architecture |
| ADR-0003-product-portfolio-and-package-taxonomy.md | Accepted | Product portfolio, offer boundaries, package taxonomy |
| ADR-0004-product-composition-and-provider-neutrality.md | Accepted | Product composition and provider neutrality |
| ADR-0005-offer-graduation-standard.md | Accepted | Offer graduation and release standard |
| ADR-0009-widget-platform-authority.md | Proposed | Workbench as portable widget UI/runtime authority |
| ADR-0010-widget-contributions-registry-persistence.md | Proposed | Widget contracts, composition, and persistence authority |
| ADR-0011-portable-project-context-and-agentsam-authority.md | Proposed | .agentsam project context and configuration authority |
| ADR-0012-repository-intelligence-and-knowledge-lane-authority.md | Proposed | Live AST, structural graph, knowledge stores, semantic retrieval |
| ADR-0013-local-studio-identity-and-provider-grant-ownership.md | Accepted | Local Studio identity authority and provider OAuth grant ownership |

| ADR-0014-samos-system-architecture-and-runtime-authority.md | Accepted | SamOS purpose, kernel ownership, runtime authority and system invariants |
| ADR-0015-native-first-polyglot-computational-architecture.md | Accepted | Language responsibilities, ABI, interoperability and native conformance |

## Historical numbering collision

Two accepted records currently use the ADR-0003 sequence: the CoPro architecture record and the product portfolio record. Their complete filenames are distinct, but number-only references are ambiguous. This is a historical collision; do not silently renumber either accepted record or change cross-repository references. Resolve it through a deliberate numbering decision if/when the cross-repository references are reconciled.

## Reading and implementation

ADRs explain why the system is shaped this way. Product behavior and acceptance criteria belong in PRDs; detailed contracts, schemas, and implementation guidance remain in their architecture/protocol documents.

A record's status describes the decision, not deployment completion. In particular, the widget ADRs remain Proposed until their authority, portability, desktop parity, and persistence acceptance evidence has been reviewed.

The project-scoped discovery pointer is .agentsam/architecture/decisions/.
