# Deterministic capabilities and product presets

AgentSam SDK treats useful mechanics as deterministic capabilities first. Model/agent orchestration is an optional consumer of those capabilities, not a prerequisite for using them.

## Contract

A capability has a stable ID, kind, runtime, side-effect class, CLI/library entry point where applicable, and explicit model requirement. The canonical data SSOT is `protocol/capabilities/manifest.json`; `src/capabilities/manifest.js` is only its runtime reader. Presets follow the same rule through `protocol/presets/catalog.json`.

```js
import { getCapabilityManifest, repositorySnapshot } from '@inneranimalmedia/agentsam-sdk/capabilities';
import { getPresetCatalog } from '@inneranimalmedia/agentsam-sdk/presets';
```

Raw machine-readable data is also shipped through the `/capability-manifest` and `/preset-catalog` package subpaths.

```sh
agentsam capabilities
agentsam capabilities repository.snapshot --json
agentsam capabilities --account --json
agentsam capabilities --offline --stable
```

The default command prints every portable declaration (including experimental and package-only APIs), then the authenticated host's capability definitions, tool metadata and recorded provider grants. `--offline` avoids account network discovery; `--stable` filters the local human-readable list. `--account` focuses on the live account catalog and `--effective` includes the account/machine observations. An unavailable catalog is explicitly labeled, and registry state never implies executable authority.

This registry is intended to drive CLI/terminal UI discovery, AgentSam/MCP tool selection, docs, verification, and workflow capability resolution. It is deliberately not a second hosted tools database.

## Current registry inventory (source-backed)

The checked-in [generated registry reference](reference/AGENTSAM-REGISTRY.generated.md) lists **every** declared capability/primitive, registered CLI root, native setup recipe, top-level APP manifest and catalogued package from this checkout. It is derived directly from their actual source authorities and drift-gated by `npm run verify:registry` rather than manually maintained here.

```bash
agentsam capabilities --inventory --json
agentsam capabilities --inventory --commands --search machine
agentsam capabilities --inventory --packages --search brand
agentsam explain capability workspace.write
agentsam explain command app
npm run docs:registry:check
```

A manifest entry with `status: stable` is still **a declaration**, not universal proof of a bound handler or an authorized runtime. `capability.status` reports handler binding; `capability.invoke` only invokes allowlisted operations under host authorization. Some entries explicitly set `deterministic: false`, and `repository.audit` is an `agent_primitive` requiring an injected reasoner. Do not call everything in the registry deterministic merely because the list is printed under that CLI heading.

### Separate authorities, one discoverable product system

| Inventory | Canonical owner | Meaning |
| --- | --- | --- |
| CLI commands | `src/cli/command-catalog.js` | Registered `agentsam ...` entrypoints; the [cheat-sheet and workflow guide](reference/AGENTSAM-CLI-WORKFLOWS.md) are user-facing projections |
| Capabilities | `protocol/capabilities/manifest.json` + host adapter | Operation IDs, effects and schemas; actual handler availability and approvals are resolved separately |
| Native tooling recipes | `src/lib/setup/recipes.js` | Installable prerequisites; see [setup contract](contracts/capability-install-planner.md) |
| Applications and installs | `agentsam.app.json`, platform product catalog and host installation records | Definition, commercial catalog, bundle inclusion and account installation are distinct facts |

AgentSam CLI/SDK orchestrates substantial existing applications and domain packages, not disposable demos. Precise status wording remains important: *declared*, *packaged*, *implemented*, *verified*, *merged*, *deployed*, or *shipped*. See [delivery closure](standards/DELIVERY_CLOSURE.md).

Portable public CMS authority covers editable public websites, branding, media, sections, navigation, drafts, previews and publications; CAD, commerce, manufacturing and machine data keep separate product-domain ownership. An app-local `packages/` path is a packaging location, not automatic evidence that each module is intentionally private or unavailable for future public SDK reuse.

## Scene and source-format interoperability

**IAMScene v2 authoring is an experimental, separate file-version contract.**
The v1 JSON document and v1 Three.js runtime remain the active render path.
`@inneranimalmedia/iamscene` now exposes independently keyed v2 scenes,
objects, geometry/material assets, environments, cameras, lights, simulation
settings, states, events, animations and data sources. Its v2 create, validate,
migrate and edit SDK APIs are declared `api_only`; render/simulation/event
execution and selection-aware host inspector are **not** declared working.
`agentsam.scene-document.v2` from `@inneranimalmedia/agentsam-contracts`
is the shared operation/receipt vocabulary. The full Spline-to-PrimeTech
capability audit and acceptance gates are in
`docs/architecture/PRIMETECH_SCENE_V2_READINESS.md`.


**Authority is split by responsibility, not duplicated by app.** The root
`contracts/source-types.v2.json` is the universal format/detection identity
catalog; the published `@inneranimalmedia/agentsam-contracts/source-types`
build mirrors it. These records do **not** imply a working importer, editor,
renderer, exporter or round-trip converter.

`@inneranimalmedia/iamscene` owns its own real
`createIAMSceneFormatRegistry()` adapters and portable editable
`.iamscene` / `.iamgeometry` documents. It reports four independent
operations—**import, export, live-reference, round-trip**—and concrete
limitations. An extension can be recognized and its source bytes verified
without any ability to import or export its semantics. The native OCCT
operations depend on a separately verified, selected runtime; STEP/BREP/IFC
export is not a claim that full CAD/BIM import or authoring is implemented.

Root `protocol/capabilities/manifest.json` is the public discovery
authority for capabilities exposed by this package. `api_only: true` means
an SDK interface is declared, **not** that an agent or hosted tool dispatcher
has a bound and authorized handler. Runtime agent availability must still be
probed through the actual host adapter.

`packages/iamscene/agentsam.package.json` is the package-catalog entry;
`scripts/catalog/build_catalog.py` and `scripts/registry/generate.mjs`
generate `packages/catalog/generated/packages.json`,
`src/registry/generated/inventory.json` and `agentsam.yaml`. **Edit the
source manifests, then regenerate and check**, never manually patch only a
generated view. Source schema IDs and publishing paths are registered in
`scripts/schema-registry/publish_package_schemas.py`.

```sh
iamscene formats
iamscene verify ./asset.glb
npm --prefix packages/iamscene test
npm run verify:registry
```

See `packages/iamscene/README.md` and
`packages/iamscene/test/root-source-type-coverage.test.mjs` for the
package-owned contract and verification. Neither an npm build nor a
registered extension is a proof of deployment or end-user host support.

## repository.snapshot

`repository.snapshot` is the first canonical composition primitive. It performs one read-only evidence collection pass over the current checkout and combines existing SDK mechanics:

- Git resource identity and revision
- Python repository intelligence
- Merkle root, semantic metadata root, execution-domain facts, and tree statistics
- deterministic client/server trust-boundary contradictions derived from the Merkle-bound AST graph
- package/manifests
- local knowledge/index generation when configured
- last trusted local deployment receipt when available
- a content hash over the collected evidence

It does **not** call an LLM, mutate source, index the repository, provision cloud resources, or invent platform account/workspace authority.

```sh
agentsam inspect --json
agentsam inspect --execution-domain browser --view files --json
```

```js
import { repositorySnapshot } from '@inneranimalmedia/agentsam-sdk/repository';
const snapshot = await repositorySnapshot({ cwd: process.cwd() });
```

The timestamp is not included in the content hash, so unchanged evidence produces the same `content_hash` and `snapshot_id`. The default bounded index view carries a compact `analysis.trust_boundary` summary (up to 20 contradiction cards) while the canonical full snapshot retains all deterministic findings. `agentsam security scan` consumes the same analyzer rather than maintaining a separate architecture model.

## Optional AgentSam/LLM composition

`repository.audit` is intentionally a different kind of manifest entry: an `agent_primitive`, not a deterministic evidence collector. It accepts a certified `repository.snapshot`, builds a bounded read-only evidence packet, and requires the caller to inject a `reasoner(packet)` function. The SDK does not choose a provider or model.

```js
import { createCapabilityAdapter, runRepositoryAudit } from '@inneranimalmedia/agentsam-sdk/agent';

const audit = await runRepositoryAudit({
  snapshot,
  reasoner: async packet => myModelAnalyze(packet),
});
```

The audit validator rejects mutation-oriented output keys such as jobs, executions, commits, deployments, mutations, and patches. A host Workflow may later turn validated findings/routes into plans or proposed jobs; that durable process remains outside the SDK.

`createCapabilityAdapter()` converts the same canonical manifest into a small executable tool surface. Built-in `repository.snapshot` is available without a model; `repository.audit` becomes available only when a reasoner is supplied; other capability handlers can be injected explicitly by a host. This is the intended search-and-execute boundary rather than exposing every SDK command to every agent turn.

## Product UX and power-user UX

Product entry points are intentionally small:

```sh
agentsam create myapp --preset fullstack
agentsam add knowledge
agentsam dev
agentsam inspect
agentsam deploy
```

Power-user primitives remain available:

```sh
agentsam repo snapshot
agentsam index ...
agentsam search ...
agentsam merkle ...
agentsam recon ...
agentsam security ...
agentsam deploy-receipt ...
```

Presets select a coherent starting configuration; they do not silently provision remote services. `agentsam add` records an explicit feature selection in `.agentsam/features.json`; feature-specific commands continue to own real mutations until an additive handler can satisfy the complete feature contract safely.

## Ownership boundary

The SDK owns portable deterministic implementations and contracts. A host platform owns actor authorization, account ownership, workflow durability, approvals, job materialization, provider credentials, and application records. Portable repository capabilities must never infer actor authority from Git, workspace, or tenant labels.
