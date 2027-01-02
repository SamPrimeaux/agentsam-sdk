# AgentSam SDK

**SamOS (sam.os)** is the long-term systems engineering project behind AgentSam: a programmable, distributed operational system that implements durable computational machinery for managing resources, executing and composing operations, observing state, and verifying outcomes across existing operating systems and execution environments. It operates in host user space; it is not a replacement for the host kernel. AgentSam is a product and developer-facing ecosystem built on that machinery, not the limit of its purpose.

**Engineering principle:** Resources are addressable. Operations are composable. Outcomes are observable. Authority is explicit. State is verifiable.

The objective is independent software that developers can install, program, extend and verify without depending on the founder's infrastructure, a graphical application, or a language model for deterministic operations. We aim for the discipline of mature operating-system and distributed-systems projects, not feature-count or infrastructure-size parity. This is a development direction, not a claim of completed system capabilities.

Read the [SAM system architecture](docs/architecture/SAM_KERNEL.md) and [product acceptance model](docs/architecture/SAMOS_PRODUCT_MODEL.md).

## Product experience standard

An unfinished backend is an acceptable development state. An intentionally incomplete interface is not.
We're not trying to borrow credibility from companies we've worked with. We're trying to earn credibility through the unmistakable quality of what we've built ourselves. Depth communicates capability

The layered interfaces look like physical objects. Their perspective, spacing, lighting, and separation explain a complex software ecosystem without relying on paragraphs of feature descriptions.

The product's complexity becomes its visual identity One object, multiple visual languages

The progression from technical linework through stylized clay-like geometry to photorealistic hardware is particularly relevant to AgentSam.

That's effectively the visual equivalent of moving between schematic, CAD, BIM, rendered scene, and manufactured object. InnerAnimalMedia's positioning principle
Minimal noise. Maximum impact.
Build the experience so convincingly that its quality becomes the evidence.

I'd translate that into four standards for our products:

1. Show, don't boast. A customer sees AgentSam modify actual geometry, generate a real design, or operate an application. The capability is evident without a dozen AI-agent marketing claims.

2. Make transitions feel native. Moving between a CAD schematic, an interactive 3D world, a workspace, and a cinematic presentation should feel like changing perspectives within one coherent environment—not opening unrelated software.

3. Unify craftsmanship across surfaces. The website, downloaded desktop application, mobile experience, icons, typography, materials, animation, and documentation should all feel intentionally related. Different products can have different identities without looking like different companies.

4. Let technical authenticity support visual ambition. A stunning render is valuable, but the experience becomes much more compelling when the underlying geometry, data, interactions, and saved revisions are genuinely functional.

That last point is especially important for your DreamHouse example. Imagine somebody lands on an InnerAnimalMedia project presentation. They're watching a beautifully choreographed architectural scene. The camera glides toward the entrance, transitions through a translucent schematic, and reveals the finished interior.

Then, instead of merely offering another video, the experience allows them to take control of the same world.

They explore it. Select a wall. Inspect its BIM properties. Ask AgentSam to revise something. The environment responds.

The film becomes the application, without making the user feel as though they've crossed into a completely different product. 

That's the distinction between visual spectacle and a compelling product experience. The goal isn't to convince people that InnerAnimalMedia is a major company. It's to build something that makes them wonder how a company they haven't heard of yet created an experience this refined.                                                                                                                                                    
 
**SAM** = **Systematic Autonomous Machinery** — the computational machinery of SamOS, exposed through AgentSam's public interfaces (not a person).
The conventional client variable is `sam`:

```js
import { AgentSamClient } from '@inneranimalmedia/agentsam-sdk';

const sam = new AgentSamClient();
const repo = await sam.invoke('repository.inspect', { root: '.' });
// or: await sam.repository.inspect({ root: '.' });
console.log(repo.data.summary, repo.receipt.id);
```

AgentSam also exposes the package capability and contract inventory without
assuming an installed runtime can execute a declaration:

```sh
agentsam capabilities --inventory --search iamscene
agentsam capabilities --all
# The separately installable IAMScene package verifies actual file adapters:
iamscene formats
```

The [IAMScene capability authorities](docs/architecture/SCHEMA_AUTHORITIES.md#iamgeometry-source-identity-and-format-interoperability)
distinguish source identification, package metadata, SDK API discovery and
actual import/export/round-trip adapters. No third-party format is labeled
editable or exportable solely because its extension is recognized.

See [SAM Kernel](docs/architecture/SAM_KERNEL.md) for `invoke` / `describe` / `discover`,
operation IDs, and the universal `SamResult` envelope.

**npm:** `@inneranimalmedia/agentsam-sdk` · **Source:** [GitHub](https://github.com/SamPrimeaux/agentsam-sdk)

Node 22.5+ is required. Docker is optional for container commands. Python 3.10+ is required
for the bundled Python repository tools. Rich is optional for the contributor-only terminal renderer lab.
See [release receipts](docs/RELEASES.md) for publication status.

## Install

```sh
npm install @inneranimalmedia/agentsam-sdk
# Or install the CLI globally:
npm install -g @inneranimalmedia/agentsam-sdk
```

Or install without a local Node/npm setup via the hosted installer (currently
an npm-bootstrap script; standalone SEA binaries are planned, not shipped yet):

```sh
curl -fsSL https://agentsam.inneranimalmedia.com/install | bash
# a specific version, channel, or bundled app launcher:
curl -fsSL https://agentsam.inneranimalmedia.com/install | bash -s -- --version 2.6.3
curl -fsSL https://agentsam.inneranimalmedia.com/install | bash -s -- --channel beta
curl -fsSL https://agentsam.inneranimalmedia.com/install | bash -s -- --app cad
```

The identity workspace is included through `@inneranimalmedia/agentsam-sdk/identity`.
It is not a separate npm installation. A container is not required to import SDK modules
or use local scaffolding/indexing.

## Create a local application

```sh
agentsam create my-agent --preset fullstack
cd my-agent
npm install
npm run smoke
agentsam dev
```

Presets are deterministic configuration bundles, not model prompts. Available starting presets are
`fullstack`, `cms`, `prototype`, and `data`; they select an existing scaffold lane plus explicit feature
and capability IDs. They do not silently provision cloud resources. The older
`agentsam init --name my-agent --yes` scaffold entry point remains available for compatibility.

The generated project contains a Git repository, local SQLite database, environment templates, a Node
API, and terminal commands. Local setup does not require an IAM account, cloud credentials, a model, or
a tunnel. Use `agentsam add <feature>` to record an explicit feature selection and its capability set.

AgentSam's own local session and run state uses one SQLite database at
`<projectRoot>/.agentsam/data/agentsam.sqlite`. A deployed project's application
storage remains its declared infrastructure; see [storage architecture](docs/architecture/STORAGE.md).

Without a global install, use `npx @inneranimalmedia/agentsam-sdk create my-agent --preset fullstack`.

## MCP setup

Register MCP servers into `~/.agentsam/mcp/` and sync IDE adapters:

```sh
agentsam mcp add inneranimalmedia --client cursor
agentsam mcp add cloudflare-api --client cursor
agentsam mcp list --bundles          # Cloudflare portal bundles + pack scopes
agentsam mcp scopes cloudflare-bindings
agentsam mcp doctor cloudflare-api
```

Cloudflare MCP portals (bindings, builds, browser, …) are **server bundles**, not
OAuth clients. AgentSam Cloudflare OAuth stays pack-scoped (`agentsam` pack includes
`mcp-portals.read` / `mcp-portals.write`). Never request the full ~315-scope catalog
at connect time — upgrade with `agentsam cloudflare permissions authorize --packs …`.

Portal-hosted OAuth (Cloudflare’s own consent on `*.mcp.cloudflare.com`) is separate
from AgentSam’s CF connection token. Keep tokens in each client’s credential store;
do not commit them.

## Lifecycle hooks and portable agent adapters

`@inneranimalmedia/agentsam-hooks` and the SDK `/hooks` export provide a
provider-neutral `agentsam.hook.v1` lifecycle boundary. In-process JavaScript and
TypeScript callbacks use the same JSON envelope as Python, Go, Rust, command, and
HTTP hooks. Pre-tool/model policy fails closed by default; observational hooks
fail open with bounded, value-free receipts.

The package also supplies composable host ports for model providers, capabilities,
MCP tools, LSP requests, and bounded sub-agent delegation. `runAgentSamTurn({ hooks })`
instruments the existing autonomous tool loop directly, including capped
`agent_stop` continuation. No hook config depends on a particular username, home
directory plugin, model vendor, or operator account. `agentsam hooks status|list|executions`
shows code, project-config, and stored hooks through one ordered contract. The optional
schema pack uses opaque owner/scope keys rather than tenant/workspace dependencies. See
[`packages/agentsam-hooks/README.md`](packages/agentsam-hooks/README.md).

## Index an existing repository

```sh
agentsam init . --yes --include src,docs
agentsam index plan
agentsam index run
agentsam search "configuration loading"
agentsam repo snapshot --save
```

Choose literal files/directories that actually exist in your repository. Initial indexing
is local AST/text work and makes no embedding calls. Unchanged content is cached; saved
generations retain source provenance. Explicit Gemini embedding requests and Postgres
storage are optional. See [portable knowledge](docs/portable-knowledge.md).

The JavaScript/TypeScript parser records syntactic relationships, not a fully resolved
semantic call graph. Model/dimension changes create a distinct embedding profile.
Python-backed snapshots capture repository composition and Git churn.

## Native Machine engine

AgentSam's deterministic Rust perception engine is also published independently
on crates.io. A clean machine does not need this repository checked out:

```sh
cargo install agentsam-machine-cli
agentsam-machine --help
agentsam-machine inspect . --json
```

The Cargo package is named `agentsam-machine-cli`; the installed executable is
`agentsam-machine`. Standalone Cargo installs normally place it in `~/.cargo/bin`.

The AgentSam npm CLI also owns one user-level Machine runtime shared by every
repository on that computer:

```sh
agentsam machine status
agentsam machine install
agentsam machine update
agentsam machine doctor
```

Managed versions live under `~/.agentsam/runtimes/machine/versions/<version>/`
with `current.json` selecting the active version. AgentSam resolves this managed
runtime before environment overrides, PATH binaries, or contributor source-tree
fallbacks. Projects keep their own evidence/state under `<repo>/.agentsam/`; they
do not install or choose a Machine executable.

The crates.io distribution is self-contained: the published CLI resolves the
published `agentsam-machine-core` crate by version. Deleting a local AgentSam SDK
checkout does not affect a registry installation. Install/update are explicit and
do not run just because a user enters a repository. Precompiled npm-native
platform binaries remain a separate future distribution lane; the current managed
installer uses Cargo and therefore requires a Rust/Cargo toolchain.

## Product and capability map

AgentSam is a working CLI/SDK and application ecosystem, not a single demo application. Its command catalog, deterministic capability contracts, native package setup recipes, standalone APP manifests, reusable packages, and per-host/account installation records are **different authorities**.

- [Generated registry reference](docs/reference/AGENTSAM-REGISTRY.generated.md) — current commands, all declared capabilities, four setup recipes, APP manifests and package inventory. Regenerate with `npm run docs:registry`; `npm run verify:registry` fails if the generated reference drifts.
- [CLI workflows](docs/reference/AGENTSAM-CLI-WORKFLOWS.md) — practical command-to-outcome map, including brand, Machine, plans, database, runtime, apps and release evidence.
- [Capability install planner](docs/contracts/capability-install-planner.md) — provider-native prerequisites vs `agentsamd` runtime placement vs actual app/plugin installations.
- [APP contract](docs/architecture/AGENTSAM_APPLICATION_CONTRACT.md) — portable product identity; build-time `included_apps` does not install new apps for an existing customer.

`agentsam app install <id>` currently **prints** distribution instructions; a durable post-download Local Studio APP installation/activation is a distinct product gate. `agentsam capabilities` prints declarations, not proof that every host has the required handler and authorization. See [Delivery closure](docs/standards/DELIVERY_CLOSURE.md) before labeling a workflow shipped.

## Capability discovery and available kits

The canonical machine-readable capability registry is available through `agentsam capabilities --json`
and `@inneranimalmedia/agentsam-sdk/capabilities`. `agentsam inspect --json` runs the canonical
read-only `repository.snapshot` composition primitive. See [Capabilities and presets](docs/CAPABILITIES.md).

| Capability | Entry point | Guide |
| --- | --- | --- |
| Capability registry + presets | `agentsam capabilities`, `/capabilities`, `/presets` | [Capabilities](docs/CAPABILITIES.md) |
| Portable AgentSam skills | `agentsam skills`; `/skills` | [Skills](skills/README.md) |
| Lifecycle hooks + MCP/LSP/sub-agent adapters | `/hooks`; `agentsam-hooks` | [AgentSam Hooks](packages/agentsam-hooks/README.md) |
| Canonical repository snapshot | `agentsam inspect --json`; `/repository` | [Capabilities](docs/CAPABILITIES.md) |
| Git context and bridge client | `agentsam context --json`; `/git-context`, `/bridge-client` | [Portable context](docs/PORTABLE_CONTEXT.md) |
| Identity contracts and adapters | `/identity`; `agentsam identity init` | [Identity](packages/identity/README.md) |
| Repository knowledge | `agentsam index`, `search`, `repo`; `/knowledge` | [Knowledge](docs/portable-knowledge.md) |
| File integrity | `agentsam merkle`; `/merkle` | [Merkle](docs/MERKLE.md) |
| Security, trust-boundary scan, and repair | `agentsam security`; `/security` | [Security](docs/SECURITY.md) |
| Mini prototypes | `agentsam mini`; `/mini` | [Mini](docs/MINI.md) |
| Machine Intelligence (MINI/APP/WORLD ladder) | world-state / maturity (in progress) | [Machine Intelligence](docs/MACHINE_INTELLIGENCE.md) · [Tomorrow briefing](docs/plans/TOMORROW-MACHINE-FIRST-BRIEFING.md) |
| Recon bounded-worker packets | `agentsam recon pack\|validate` | [Recon](docs/RECON.md) |
| Local containers | `agentsam dockerize`; `/dockerize` | [Dockerize](docs/DOCKERIZE.md) |
| Background indexing service | Docker `knowledge_service`; `/knowledge-service-client` | [Knowledge service](docs/knowledge-service.md) |
| Interactive AgentSam + native machine runtime | `agentsam`, `agentsam resume`, `whoami`, `status`, `models`, `runtime` | [CLI shell](docs/CLI_SHELL.md) |

Export suffixes such as `/identity` mean imports from
`@inneranimalmedia/agentsam-sdk/identity`. Use `agentsam <command> --help` where supported.

## AgentSam apps

Reusable, independently runnable products live under `apps/` — currently
`cad-creator` (CAD/robotics engineering station) and `ecommerce-cms-agentsam`
(CMS authoring), with `local-studio` as the hosting Worker. Each declares an
`agentsam.app.json` manifest (id, package name, surfaces, runtime readiness,
and its own `preview`/`info`/`doctor`/`scaffold` commands) and ships its
own `bin/` entry point, so an app is usable standalone via its own binary
(e.g. `agentsam-cad-creator`) or discoverable through the parent CLI:

```sh
agentsam app list
agentsam app info cad-creator
agentsam app doctor cad-creator
agentsam app preview cad-creator
agentsam app scaffold cad-creator ./my-project
```

An app remaining independently runnable/testable/packageable while AgentSam
gives it a uniform discovery surface is the intended shape — not every app is
equally far along yet; `agentsam app info <id>` reports each app's actual
runtime readiness rather than assuming parity.

## MCP client & client adapters

AgentSam manages MCP server connections as the connection authority (`~/.agentsam/mcp/`)
and materializes client configurations for installed editors (Cursor `~/.cursor/mcp.json`,
Claude Desktop config):

```sh
agentsam mcp add inneranimalmedia
agentsam mcp list
agentsam mcp status inneranimalmedia
agentsam mcp doctor inneranimalmedia
agentsam mcp remove inneranimalmedia --client cursor
```

## Repeatable agent runtime evaluation

Run the same saved lookup records, scripted provider responses, and grading
checks before and after a runtime change. This is an offline runtime
conformance gate, not a benchmark of live model quality.

```sh
agentsam eval replay --json > before.json
# Make the change, then run from that revision.
agentsam eval replay --json > after.json
agentsam eval compare --baseline before.json --candidate after.json --json
```

Add `--case <id>` to isolate one failing case. Both replay and compare return
a failing exit code when a check fails; compare rejects different fixtures or
grading criteria and names each changed step. See
[Agent turn results and continuation](docs/architecture/PROVIDER-TOOLS-AND-COMPACTION.md#agent-turn-results-and-continuation).

For applications using AgentSam or external providers, grade recorded observations
with `agentsam eval grade`, then produce bounded review input with `agentsam eval workflow-input`.
Import the built-in account workflow template with:

    agentsam workflows create "Agent trace and evaluation" --template agent-trace-evaluation

See [the workflow template and examples](templates/workflows/README.md).
The hosted workflow requires review of caller-graded results; it does not automatically
ingest provider traces or independently attest to them.

## Live agent evaluation telemetry

Capture real live agent receipts (MCP tool telemetry, git diff, gate verification,
and run metadata) into `agentsam_eval_runs` and `agentsam_model_eval_observations`:

```sh
agentsam eval live start --suite sdk-real-work-20260919 --case cad-shell-unification --client cursor --model "Muse Spark 1.3"
# ... agent executes real work ...
agentsam eval live status
agentsam eval live finish --gate PASS --remote
```

## Optional background service

```sh
agentsam dockerize --type knowledge_service --name agentsam-knowledge \
  --repository app=/absolute/path/to/repository
```

The preset builds a small runtime image, mounts source read-only, exposes an authenticated
localhost job API, and preserves indexes/jobs in a Docker volume. Embeddings are disabled
by default. It uses the same SDK indexing engine; CocoIndex is not a dependency.

The service is a separate deployment target. It does not automatically connect production
Workers, ingest customer repositories, schedule scans, or supply end-user authorization.
The fetch-only `/knowledge-service-client` export can be used by a Worker after the host
authorizes its caller. Other local tooling uses Node APIs.

## AgentSam Remote Control

AgentSamRC is an installable AgentSam plugin/runtime capability that connects the existing
plugin/MCP authorization system to enrolled AgentSam machines. It uses the existing Worker
host and does not replace InnerAnimalMedia MCP or require a second Worker deployment.
See the [AgentSam Remote Control install and operator guide](docs/agentsam-remote-control/README.md)
and its [architecture boundaries](docs/agentsam-remote-control/ARCHITECTURE.md).

## Host integration and ownership

Deterministic SDK capabilities remain useful without a model. The installed CLI adds a portable local
runtime for explicit model selection, bounded tool orchestration, secure machine-local credential lookup,
project-scoped execution approvals, provider-neutral resumable sessions, and usage/cost receipts. Those
local records live under the user's AgentSam home state rather than portable repository config.

Production actor/account authorization, shared credential vaults, workflow durability, remote job ownership,
and application records still belong to the consuming host. Git/repository identity never proves actor
authority, and the SDK does not create a second platform tools database. The old `scaffoldProject()` export
is deprecated; use `agentsam create` or the local scaffold commands.

This repository owns portable code once. Applications import it and provide adapters;
they do not mirror SDK trees. [Ownership protocol](protocol/README.md).

## Development and releases

```sh
npm ci
npm run verify:release
```

Release verification runs Node/identity tests, bootstrap and package checks, installed
tarball fixtures in unrelated repositories, Python tests, and a complete dependency scan.
[Development](DEVELOPMENT.md) · [Release receipts](docs/RELEASES.md) ·
[Branch archive](docs/branch-archive-2026-09-02.md).

License: FSL-1.1-MIT (source-available; each version converts to MIT two years after release). The Python client and shared contract packages stay MIT; see [LICENSING.md](LICENSING.md). Optional visual experiments and host-specific integrations retain their
documented boundaries; they are not automatically installed into customer applications.

<!-- agentsam:trademark-notice -->
> Independent project. Not affiliated with, endorsed by, or sponsored by Cloudflare, Inc. or by any other company whose products are named here. Cloudflare is a registered trademark of Cloudflare, Inc. Other names are trademarks of their respective owners. See [TRADEMARKS](https://github.com/SamPrimeaux/agentsam-sdk/blob/main/TRADEMARKS.md).
