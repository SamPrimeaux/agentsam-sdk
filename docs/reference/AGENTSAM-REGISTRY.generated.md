# AgentSam registry reference (generated)

> GENERATED FILE — DO NOT HAND EDIT. Run `node scripts/registry/generate-docs.mjs` to regenerate, or `node scripts/registry/generate-docs.mjs --check` to detect drift.

**Purpose:** source-backed documentation of existing machinery. This is an index of declarations and packaging, **not** proof of installation, handler readiness, provider permissions, or a shipped user journey.

## Registry summary

| Source authority | Count | Meaning |
| --- | ---: | --- |
| `src/cli/command-catalog.js` | 94 | Registered top-level CLI command entries |
| `protocol/capabilities/manifest.json` | 96 | Capability and agent-primitive declarations |
| `src/lib/setup/recipes.js` | 4 | Native prerequisite install recipes |
| `apps/*/agentsam.app.json and packages/*/agentsam.app.json` | 7 | APP manifests discoverable from this checkout |
| `packages/catalog/generated/packages.json` | 63 | Package inventory rows (not npm publication proof) |

Manifest status: 59 stable, 37 experimental, 17 explicitly non-deterministic. Host binding and approval remain separate.

## CLI command authority

| CLI root | Topic | Catalog summary |
| --- | --- | --- |
| `agentsam a2a` | runtime | Agent-to-Agent protocol discovery, delegation and task lifecycle |
| `agentsam acp` | runtime | Agent Client Protocol editor integration and agent registry |
| `agentsam add` | create | Add an explicit feature/capability selection |
| `agentsam agent` | work | Discover and execute local or interoperable agents |
| `agentsam api-key` | start | Provision and manage account-delegated and resource-scoped AgentSam credentials |
| `agentsam app` | create | Bundled AgentSam apps launcher |
| `agentsam assist` | start | Choose software architecture using deterministic questions |
| `agentsam ast` | work | Inspect live code AST and creative resource objects without an index |
| `agentsam auth` | start | Who is authenticated, which credential is used, and how to fix it |
| `agentsam autorag` | work | AutoRAG configure/probe helpers |
| `agentsam billing` | runtime | Billing account relationships (not --billing-project) |
| `agentsam brand` | work | Deterministic brand intelligence |
| `agentsam cad` | work | CAD: project tools (design_project_*/design_model_*), Blender/OpenSCAD/FreeCAD, OCCT native via design_model_build |
| `agentsam capabilities` | create | Inspect capability contracts, including experimental and package-only APIs |
| `agentsam cheat-sheet` | start | Organized command groups (gcloud-like) |
| `agentsam choose` | start | Choose an execution runtime from explicit goals |
| `agentsam cloudflare` | runtime | Wrangler reads + Worker CPU profiles |
| `agentsam codebaseindex` | work | Guided codebase ingest: materials, allowlist, embeddings, storage |
| `agentsam compute` | runtime | Provider-neutral runtime inventory, capability selection and setup planning |
| `agentsam connections` | runtime | Inspect execution connections |
| `agentsam container` | runtime | Apple Container and Docker through one set of container operations: providers, setup, list, create, start, stop, delete, shell |
| `agentsam context` | work | Git + bridge context and optional instruction/profile preview |
| `agentsam create` | create | Scaffold a new AgentSam project from a preset |
| `agentsam credentials` | start | Audit credential evidence, verification coverage and drift (never prints secrets) |
| `agentsam db` | runtime | Discover account-connected stores; list, create and delete D1 databases; full table and row CRUD; manage project SQLite |
| `agentsam deploy` | runtime | Graduate intentionally to cloud |
| `agentsam deploy-receipt` | runtime | Merkle deploy/checkpoint receipts |
| `agentsam design` | work | Find and read saved Local Studio designs and scenes |
| `agentsam dev` | work | Run this project’s npm dev script |
| `agentsam dockerize` | create | Build/run supported containers |
| `agentsam doctor` | start | Platform diagnostics: CLI, auth, runtime, machine, remote, MCP |
| `agentsam document` | work | Inspect and extract PDFs locally with page-level evidence |
| `agentsam engine` | runtime | Discover, audit, benchmark, and govern local AI engines |
| `agentsam env` | start | Provider profile / shell loader helpers |
| `agentsam eval` | runtime | Context fixtures, trace grading and workflow evaluation |
| `agentsam exec` | work | Run one AgentSam turn noninteractively with scoped capabilities and permissions |
| `agentsam explain` | start | Explain a runtime or package from the offline catalog |
| `agentsam geaux` | work | Open the engineering companion or run a bounded engineering task |
| `agentsam go` | runtime | Go product discover/build/deploy |
| `agentsam goals` | inside | List and manage shared account goals |
| `agentsam goap` | inside | Inspect local GOAP and manage shared repository goals |
| `agentsam google-cloud` | runtime | Google Cloud auth, projects, Compute Engine, IAM and billing |
| `agentsam help` | start | Interactive or topic help from this catalog |
| `agentsam hooks` | runtime | Inspect lifecycle hooks, sources, and execution receipts |
| `agentsam identity` | create | Identity portal, providers, protocol surfaces |
| `agentsam imessage` | runtime | iMessage notifications on this Mac: status, test, allowlist, pump, install |
| `agentsam index` | work | Plan/run incremental AST (+ optional embeddings) |
| `agentsam init` | create | Adopt or reconcile an existing repository and observe system status; scaffold new projects |
| `agentsam inspect` | work | Bounded repository inspect / authority view |
| `agentsam install` | create | Install an explicitly selected plugin |
| `agentsam login` | start | Sign in and persist machine-local session |
| `agentsam logout` | start | Sign out locally |
| `agentsam machine` | work | Machine inspection, evidence crawl, and read-only code reuse proposals |
| `agentsam mcp` | runtime | Create MCP servers, connect remote servers, and inspect tools |
| `agentsam memory` | work | Source-backed long-horizon memory via authorized remote MCP |
| `agentsam merch` | work | Preflight designs against portable manufacturing profiles |
| `agentsam merkle` | work | File integrity snapshots and explorer |
| `agentsam mini` | create | Create a small local gadget |
| `agentsam models` | start | Discover machine-local provider models and signed-in account-vault model inventory |
| `agentsam ollama` | runtime | Local Ollama setup/status/models |
| `agentsam open` | start | Launch AgentSam.app or open a project directory |
| `agentsam package` | work | Audit, verify, and plan publication of distributable packages |
| `agentsam plan` | work | Inspect, select, revise and advance your engineering mission |
| `agentsam plugin` | create | Inspect and verify governed plugin products |
| `agentsam plugins` | create | Browse, install and authorize AgentSam plugins |
| `agentsam providers` | start | Configure machine-local provider credentials using secure OS-backed storage; account vault credentials remain Worker-owned |
| `agentsam py` | runtime | Manage and use the native Python SDK through the main AgentSam CLI |
| `agentsam rc` | runtime | Remote Control menu and account-owned machine management |
| `agentsam receipts` | runtime | Inspect receipt proofs and prune ephemeral AgentSam workdirs |
| `agentsam recon` | work | Bounded-worker packets + finding reports |
| `agentsam remote` | runtime | Start, inspect, stop and diagnose the AgentSam Remote Control runtime on this machine |
| `agentsam repo` | work | Repository snapshot / observations |
| `agentsam resume` | start | Resume local sessions or list account-owned hosted metadata |
| `agentsam robotics` | work | SAM Robotics: robotics.scene.inspect/object.locate/grasp.plan/motion.plan/validate/simulate/execute/verify, robot.home, execution.cancel (model: never) |
| `agentsam run` | work | Inspect and control AgentSam runs across local or hosted control planes |
| `agentsam runtime` | runtime | Manage an AgentSam runtime instance and connect it to an account-owned machine record |
| `agentsam rust` | runtime | Rust/Wasm scaffold, doctor, check, build, dev, explicit deploy |
| `agentsam sam` | runtime | Inspect the SAM operations runtime, installed handlers and availability |
| `agentsam scaffold` | create | Generate CMS or worker-api starter |
| `agentsam search` | work | Retrieve indexed code/text |
| `agentsam security` | work | Dependency + trust-boundary scan |
| `agentsam session` | start | List and resume local conversations; inspect account-owned hosted metadata |
| `agentsam settings` | start | Your full account settings: notifications, preferences, rules, skills, hooks, agents, memory, MCPs, storage, browser, policy, GitHub App |
| `agentsam setup` | start | Discover → plan → approve → install capabilities (Homebrew-style) |
| `agentsam shell` | inside | Interactive slash-command shell |
| `agentsam site` | work | Project-scoped site.scrape crawl and evidence |
| `agentsam skill` | start | Create, inspect, install, and invoke a specific skill |
| `agentsam skills` | create | Every offered skill with state; guided setup into ~/.agentsam/skills |
| `agentsam status` | runtime | Account, models, terminal, and deploy status |
| `agentsam terminal` | runtime | Device identity, persistent shells and recorded terminal sessions (not conversations) |
| `agentsam tunnel` | runtime | Make this computer reachable through Cloudflare, Tailscale, ngrok, SSH or your own address |
| `agentsam update` | runtime | Preview CLI updates; explicitly apply to a verified global npm installation |
| `agentsam whoami` | start | Verified account identity, credential scopes and observed capabilities |
| `agentsam workflows` | work | See, create, review and edit your workflows, and watch their runs |

## Protocol capabilities and primitives

| ID | Domain | Kind | Status | Deterministic | Effect classification | CLI mapping |
| --- | --- | --- | --- | --- | --- | --- |
| `agentsam_cf_d1_list` | database | capability | stable | no | `network-read` | — |
| `agentsam_d1_create` | database | capability | stable | no | `external-write` | — |
| `agentsam_d1_delete` | database | capability | stable | no | `external-write` | — |
| `agentsam_d1_query` | database | capability | stable | no | `network-read` | — |
| `agentsam_d1_write` | database | capability | stable | no | `external-write` | — |
| `agentsam_sqlite_create` | database | capability | stable | yes | `filesystem-write` | — |
| `agentsam_sqlite_delete` | database | capability | stable | yes | `filesystem-write` | — |
| `agentsam_sqlite_edit` | database | capability | stable | yes | `filesystem-write` | — |
| `agentsam_sqlite_get` | database | capability | stable | yes | `none` | — |
| `agentsam_sqlite_list` | database | capability | stable | yes | `none` | — |
| `agentsam_sqlite_restore` | database | capability | stable | yes | `filesystem-write` | — |
| `blender.build` | cad | capability | experimental | no | `artifact-write` | `agentsam cad blender build <recipe.json> --out <model.blend> --json` |
| `blender.export` | cad | capability | experimental | no | `artifact-write` | `agentsam cad blender export <model.blend> --format <glb\\|stl\\|obj> --out <artifact> --json` |
| `blender.inspect` | cad | capability | experimental | yes | `none` | `agentsam cad blender inspect <model.blend> --json` |
| `blender.render_preview` | cad | capability | experimental | no | `artifact-write` | `agentsam cad blender render-preview <model.blend> --out <preview.png> --json` |
| `blender.status` | cad | capability | experimental | yes | `none` | `agentsam cad blender status --json` |
| `brand.plan` | brand | capability | stable | yes | `none` | `agentsam plan brand` |
| `brand.resolve` | brand | capability | stable | yes | `none` | `agentsam brand resolve` |
| `brand.scan` | brand | capability | stable | yes | `none` | `agentsam brand scan` |
| `cad.building.export` | cad-bim | capability | experimental | no | `filesystem-write` | — |
| `capability.describe` | tool | capability | stable | yes | `none` | — |
| `capability.invoke` | tool | capability | stable | yes | `delegated-execution` | — |
| `capability.search` | tool | capability | stable | yes | `none` | — |
| `capability.status` | tool | capability | stable | yes | `none` | — |
| `cloudflare.cpu.audit` | cloudflare | agent_primitive | experimental | no | `none` | — |
| `cloudflare.cpu.profile` | cloudflare | capability | experimental | yes | `none` | `agentsam cloudflare cpu analyze <profile.cpuprofile>` |
| `cloudflare.d1.schema` | database | capability | stable | yes | `network-read` | — |
| `cloudflare.wrangler.native` | cloudflare | capability | experimental | no | `network-read` | `agentsam cloudflare run <command>` |
| `context.resolve` | agent | capability | experimental | yes | `none` | — |
| `deploy.receipt` | delivery | capability | stable | yes | `local-state` | `agentsam deploy-receipt capture` |
| `iamscene.format.export` | scene-interchange | capability | experimental | yes | `none` | — |
| `iamscene.format.import` | scene-interchange | capability | experimental | yes | `none` | — |
| `iamscene.format.list` | scene-interchange | capability | experimental | yes | `none` | — |
| `iamscene.format.reference` | scene-interchange | capability | experimental | yes | `none` | — |
| `iamscene.format.round-trip` | scene-interchange | capability | experimental | yes | `none` | — |
| `iamscene.native.export` | scene-interchange | capability | experimental | no | `local_write` | — |
| `iamscene.v2.create` | scene-authoring | capability | experimental | yes | `none` | — |
| `iamscene.v2.edit` | scene-authoring | capability | experimental | yes | `none` | — |
| `iamscene.v2.migrate` | scene-authoring | capability | experimental | yes | `none` | — |
| `iamscene.v2.validate` | scene-authoring | capability | experimental | yes | `none` | — |
| `identity.init` | app | capability | stable | yes | `filesystem` | `agentsam identity init` |
| `knowledge.index` | repository | capability | stable | yes | `local-state` | `agentsam index run` |
| `knowledge.search` | repository | capability | stable | yes | `none` | `agentsam search "query"` |
| `machine.inspect` | repository | capability | stable | yes | `local-state` | — |
| `merkle.snapshot` | integrity | capability | stable | yes | `local-state` | `agentsam merkle snapshot` |
| `plan.create` | planning | capability | stable | yes | `local-state` | — |
| `plan.list` | planning | capability | stable | yes | `none` | — |
| `plan.next` | planning | capability | stable | yes | `none` | — |
| `plan.show` | planning | capability | stable | yes | `none` | — |
| `plan.status` | planning | capability | stable | yes | `local-state` | — |
| `plan.step.accept` | planning | capability | stable | yes | `local-state` | — |
| `plan.step.add` | planning | capability | stable | yes | `local-state` | — |
| `plan.step.depends` | planning | capability | stable | yes | `local-state` | — |
| `plan.step.evidence` | planning | capability | stable | yes | `local-state` | — |
| `plan.step.status` | planning | capability | stable | yes | `local-state` | — |
| `planning.goap` | planning | capability | stable | yes | `none` | — |
| `primetech.procedure.run` | workflow | capability | experimental | no | `none` | — |
| `project.create` | repository | capability | stable | yes | `filesystem-write` | — |
| `project.delete` | repository | capability | stable | yes | `filesystem-write` | — |
| `project.discover` | repository | capability | stable | yes | `none` | — |
| `project.edit` | repository | capability | stable | yes | `filesystem-write` | — |
| `project.get` | repository | capability | stable | yes | `none` | — |
| `project.list` | repository | capability | stable | yes | `none` | — |
| `project.restore` | repository | capability | stable | yes | `filesystem-write` | — |
| `recon.pack` | agent | capability | stable | yes | `none` | `agentsam recon pack` |
| `repository.audit` | repository | agent_primitive | stable | no | `none` | — |
| `repository.crawl` | repository | capability | stable | yes | `local-state` | `agentsam machine crawl <path> --json` |
| `repository.intelligence` | repository | capability | stable | yes | `none` | `agentsam repo snapshot` |
| `repository.mine` | repository | capability | stable | yes | `local-state` | `agentsam machine mine <path> --against <path> --json` |
| `repository.snapshot` | repository | capability | stable | yes | `none` | `agentsam inspect --json` |
| `sam.evidence.begin` | evidence | capability | experimental | yes | `local_write` | — |
| `sam.evidence.capture` | evidence | capability | experimental | yes | `local_write` | — |
| `sam.evidence.compare` | evidence | capability | experimental | yes | `local_write` | — |
| `sam.evidence.deliver` | evidence | capability | experimental | yes | `local_write` | — |
| `sam.evidence.ingest` | evidence | capability | experimental | yes | `local_write` | — |
| `sam.evidence.seal` | evidence | capability | experimental | yes | `local_write` | — |
| `scaffold.create` | app | capability | stable | yes | `filesystem` | `agentsam create <name> --preset <preset>` |
| `security.scan` | security | capability | stable | yes | `network-optional` | `agentsam security scan` |
| `site.scrape` | web | capability | experimental | no | `network+filesystem;R2-only-with-explicit-authorization` | `agentsam site scrape` |
| `terminal.exec` | terminal | capability | experimental | no | `local-runtime` | — |
| `test.run` | tool | capability | stable | no | `filesystem-write` | — |
| `theme.storefront.shell` | theme | capability | experimental | yes | `none` | — |
| `tools.search` | agent | capability | experimental | yes | `none` | — |
| `workgraph.adapter.business` | workgraph | capability | experimental | yes | `none` | — |
| `workgraph.adapter.engineering` | workgraph | capability | experimental | yes | `none` | — |
| `workgraph.adapter.mcp` | workgraph | capability | experimental | yes | `none` | — |
| `workgraph.model` | workgraph | capability | experimental | yes | `none` | — |
| `workgraph.render.gantt_model` | workgraph | capability | experimental | yes | `none` | — |
| `workgraph.render.timeline` | workgraph | capability | experimental | yes | `none` | — |
| `workspace.list` | repository | capability | stable | yes | `none` | — |
| `workspace.patch` | repository | capability | stable | yes | `filesystem-write` | — |
| `workspace.read` | repository | capability | stable | yes | `none` | — |
| `workspace.remove` | repository | capability | stable | yes | `filesystem-write` | — |
| `workspace.search` | repository | capability | stable | yes | `none` | — |
| `workspace.stat` | repository | capability | stable | yes | `none` | — |
| `workspace.write` | repository | capability | stable | yes | `filesystem-write` | — |

A `stable` declaration may still lack a resolved handler or permission in a particular host. Consult `capability.status` and the authorized host; `capability.invoke` is allowlisted, not a general-purpose CLI proxy.

## Native prerequisite recipes

| Recipe | Risk | Approval required | Provides | Platforms |
| --- | --- | --- | --- | --- |
| `cloudflare.wrangler` | low | yes | `cloudflare.wrangler` | `darwin`, `linux`, `win32` |
| `google.cloud` | medium | yes | `google.cloud.auth`, `google.cloud.doctor` | `darwin`, `linux`, `win32` |
| `image.raster.transform` | low | no | `image.raster.transform`, `image.raster.inspect` | `darwin`, `linux`, `win32` |
| `image.vectorize` | low | yes | `image.vectorize`, `image.optimize` | `darwin`, `linux`, `win32` |

Run `agentsam setup --list` for the current recipe catalog. `agentsam setup runtime` is a distinct GOAP/adapter placement lane; neither installs a third-party APP into Local Studio.

## APP definitions in the checkout

| APP ID | Manifest name | Package | CLI binary |
| --- | --- | --- | --- |
| `cad-creator` | PrimeTech | `@inneranimalmedia/agentsam-cad-creator` | `bin/agentsam-cad-creator.mjs` |
| `design-canvas` | AgentSam Design | `@inneranimalmedia/agentsam-design-canvas` | `./bin/agentsam-design-canvas.mjs` |
| `ecommerce-cms-agentsam` | AgentSam Ecommerce + CMS | `@inneranimalmedia/ecommerce-cms-agentsam` | `bin/ecommerce.mjs` |
| `goalguru` | AgentSam GoalGuru | `@inneranimalmedia/agentsam-goalguru` | — |
| `local-studio` | AgentSam | `@inneranimalmedia/agentsam-local-studio` | `bin/agentsam-studio.mjs` |
| `moviemode` | MovieMode | `@inneranimalmedia/agentsam-copro-studio` | — |
| `samsketch` | SamSketch | `@inneranimalmedia/samsketch` | — |

An APP definition is not a user-scoped installation. `agentsam app install <id>` installs and verifies the declared npm package on the device; it does not grant account access, install a native desktop bundle, or activate host-component screens.

## Package inventory

| Package ID | npm name | Catalog status | Purpose |
| --- | --- | --- | --- |
| `agentsam-3d-viewer` | `@inneranimalmedia/agentsam-3d-viewer` | needs-review | Shared framework-agnostic Three.js viewport, model viewing, and verified OCCT mesh display adapters for BIM, robot… |
| `agentsam-abs` | `@inneranimalmedia/agentsam-abs` | needs-review | AgentSam Auto Browser Shell: dual-mode Explore/Build browser surface with provider-agnostic generative navigation,… |
| `agentsam-analytics` | `@inneranimalmedia/agentsam-analytics` | needs-review | Portable account-scoped operational analytics backed by canonical AgentSam D1 tool-call events, execution timings,… |
| `agentsam-assets-core` | `@inneranimalmedia/agentsam-assets-core` | needs-review | Shared Asset Core: canonical ast_* identity, machine facts, provenance, and provider representations. Peer BrandPa… |
| `agentsam-brand` | `@inneranimalmedia/agentsam-brand` | needs-review | Deterministic Brand Intelligence + portable brand-asset promotion SDK for AgentSam (inspect, derive, plan, promote… |
| `agentsam-browser-surface` | `@inneranimalmedia/agentsam-browser-surface` | needs-review | AgentSamBrowserSurface: a portable Browse/Build browser capability with a provider registry so the lightweight Loc… |
| `agentsam-campaign` | `@inneranimalmedia/agentsam-campaign` | needs-review | Portable AgentSam campaign intelligence for promotional planning, product launches, SEO/content strategy, merchand… |
| `agentsam-cloudflare-images` | `@inneranimalmedia/agentsam-cloudflare-images` | needs-review | Shared Cloudflare Images transport: credentials, delivery URLs, and HTTP client. Content and Brand consume this — … |
| `agentsam-cms` | `@inneranimalmedia/agentsam-cms` | classified | CMS-owned operation semantics and host-independent domain behavior for ecommerce-cms-agentsam; consumes shared Age… |
| `agentsam-communications` | `@inneranimalmedia/agentsam-communications` | classified | Portable account-scoped communications with pluggable email transports, an iMessage channel and notification outbo… |
| `agentsam-connector-cloudflare` | `@inneranimalmedia/agentsam-connector-cloudflare` | needs-review | Portable Cloudflare capability connector for AgentSam applications and SDK consumers. Independent project; not aff… |
| `agentsam-content` | `@inneranimalmedia/agentsam-content` | needs-review | Portable content/library peer domain over Asset Core: lifecycle, usage, providers, intelligence, and createContent… |
| `agentsam-content-studio` | `@inneranimalmedia/agentsam-content-studio` | needs-review | Canonical React UI for AgentSam Content Studio: library, inspectors, assistant rail. Host apps provide a ContentRu… |
| `agentsam-contracts` | `@inneranimalmedia/agentsam-contracts` | needs-review | Portable AgentSam contracts for agents, runs, parent/child spawn orchestration, approvals, events, tools, authorit… |
| `agentsam-database-editor` | `@inneranimalmedia/agentsam-database-editor` | active | Portable AgentSam Database Editor — adapters for SQLite/D1/Postgres/Supabase + vectors surface. Donor: IAM /dashbo… |
| `agentsam-desktop-shell` | `@inneranimalmedia/agentsam-desktop-shell` | needs-review | Tauri desktop application and downloadable AgentSam Local Studio .app/.dmg packaging, including native bridges, bu… |
| `agentsam-docs-theme` | `@inneranimalmedia/agentsam-docs-theme` | needs-review | Violet docs skin tokens for AgentSam public guides (Systematic Autonomous Machinery). |
| `agentsam-embeds` | `@inneranimalmedia/agentsam-embeds` | classified | Installable storefront embed pack: forms, store chat/inbox and AgentSamGrow capture, with editor field schemas and… |
| `agentsam-errors` | `@inneranimalmedia/agentsam-errors` | needs-review | Canonical AgentSam runtime error normalization, classification, transport, remediation and rendering. |
| `agentsam-fonts` | `@inneranimalmedia/agentsam-fonts` | classified | Shared AgentSam font catalog client and lazy browser font loader. |
| `agentsam-goap` | `@inneranimalmedia/agentsam-goap` | needs-review | Portable AgentSam GOAP control-plane contracts and adapters over existing blackboard, ticket, workflow, execution,… |
| `agentsam-hooks` | `@inneranimalmedia/agentsam-hooks` | needs-review | Provider-neutral, language-agnostic AgentSam lifecycle hooks with callback, command, HTTP, model, tool, MCP, LSP, … |
| `agentsam-ide` | `@inneranimalmedia/agentsam-ide` | needs-review | AgentSam IDE packages — Monaco, file tree, xterm, LSP client, first-login onboarding. Rapidly deployable into Loca… |
| `agentsam-identity` | `@inneranimalmedia/agentsam-identity` | needs-review | Identity module for @inneranimalmedia/agentsam-sdk (workspace — publish via root SDK) |
| `agentsam-key-manager` | `@inneranimalmedia/agentsam-key-manager` | needs-review | AgentSam settings UI for keys + integrations. Uses agentsam-vault contracts; Kumo-style SensitiveInput primitives. |
| `agentsam-knowledge` | `@inneranimalmedia/agentsam-knowledge` | needs-review | Portable AutoRAG discovery, adapter registries, probes, and company routing contracts for AgentSam. |
| `agentsam-loading-scene` | `@inneranimalmedia/agentsam-loading-scene` | needs-review | Provider-agnostic runtime visualization with six seamless full-frame Computational Hyperspace studies driven by re… |
| `agentsam-local-shared` | `@inneranimalmedia/agentsam-local-shared` | needs-review | Private shared Local Studio chat, vault, inventory and workspace contracts. |
| `agentsam-merch` | `@inneranimalmedia/agentsam-merch` | needs-review | Provider-neutral manufacturing profiles, preflight, derivative planning, and collection-lab primitives for AgentSa… |
| `agentsam-nav` | `@inneranimalmedia/agentsam-nav` | needs-review | Reusable responsive navigation primitives for AgentSam dashboard-family applications. |
| `agentsam-occt` | `@inneranimalmedia/agentsam-occt` | needs-review | One OpenCascade engine contract with shared browser-WASM and native C++ adapters for AgentSam CAD surfaces. |
| `agentsam-provider-completeful` | `@inneranimalmedia/agentsam-provider-completeful` | classified | Portable Completeful provider adapter and AgentSam tool definitions. |
| `agentsam-queue-control` | `@inneranimalmedia/agentsam-queue-control` | needs-review | Portable AgentSam queue, job-routing, retry, scheduling, and execution-control primitives with provider adapters. |
| `agentsam-rapid-rust` | `agentsam-rapid-rust` | needs-review | AgentSam native scaffolder and lifecycle CLI for Cloudflare Rust/Wasm Workers |
| `agentsam-rc` | `@inneranimalmedia/agentsam-rc` | classified | Standalone local and authenticated remote-control MCP plugin; does not own platform device enrollment, runtime, or… |
| `agentsam-repository` | `@inneranimalmedia/agentsam-repository` | needs-review | Portable AgentSam repository identity, Merkle, semantic file metadata, persistence, and repository graph runtime c… |
| `agentsam-scoring` | `@inneranimalmedia/agentsam-scoring` | needs-review | Generic ScoreCard contract and versioned weight formulas. Raw evidence is SSOT; scores are recomputable derived vi… |
| `agentsam-sections` | `@inneranimalmedia/agentsam-sections` | needs-review | Verified renderer-driven, theme-neutral CMS section host over existing cms_components and cms_definitions; legacy … |
| `agentsam-settings` | `@inneranimalmedia/agentsam-settings` | needs-review | Portable AgentSam Settings shell, contracts, fixtures, and host adapter surface for desktop and hosted application… |
| `agentsam-shell-kit` | `@inneranimalmedia/agentsam-shell-kit` | needs-review | Compatibility facade for the AgentSam workbench shell. New code uses @inneranimalmedia/agentsam-workbench. |
| `agentsam-vault` | `@inneranimalmedia/agentsam-vault` | needs-review | AgentSam credential vault core — contracts, AES-GCM crypto, provider registry, resolver. UI lives in agentsam-key-… |
| `agentsam-work` | `@inneranimalmedia/agentsam-work` | needs-review | Portable AgentSam Work product surface: shared work contracts, fixture and HTTP hosts, project/ticket/mail/calenda… |
| `agentsam-work-graph` | `@inneranimalmedia/agentsam-work-graph` | needs-review | Core AgentSam work-graph primitive: one graph model (WorkItem, Dependency, TimelineEvent, Artifact, Evidence, Acto… |
| `agentsam-workbench` | `@inneranimalmedia/agentsam-workbench` | needs-review | Reusable AgentSam workbench primitives for agent threads, composer, browser, terminal and resizable work surfaces. |
| `analytics-ui` | `@inneranimalmedia/analytics-ui` | needs-review | Domain-neutral analytics presentation primitives for Inner Animal Media products. |
| `copro-editor` | `@inneranimalmedia/copro-editor` | needs-review | Deterministic headless CoPro edit command engine with undo and redo. |
| `copro-media` | `@inneranimalmedia/copro-media` | needs-review | Provider-neutral CoPro media asset identity, provenance, and repository contracts. |
| `copro-project` | `@inneranimalmedia/copro-project` | needs-review | Provider-neutral CoPro project document, serialization, validation, and migration contracts. |
| `copro-proof` | `@inneranimalmedia/copro-proof` | needs-review | Mechanical vertical proof that CoPro project, media, editor, timeline, render, templates, and provider contracts c… |
| `copro-provider-contracts` | `@inneranimalmedia/copro-provider-contracts` | needs-review | Provider-neutral CoPro capability contracts for media, generation, transcription, embeddings, conversion, and rend… |
| `copro-render` | `@inneranimalmedia/copro-render` | needs-review | CoPro render planning and renderer capability selection without renderer leakage into project files. |
| `copro-storage` | `@inneranimalmedia/copro-storage` | needs-review | Portable CoPro project persistence adapters for memory and browser local storage. |
| `copro-templates` | `@inneranimalmedia/copro-templates` | needs-review | Structured CoPro creative template contracts for canvas, slots, track skeletons, captions, transitions, audio cues… |
| `copro-timeline` | `@inneranimalmedia/copro-timeline` | needs-review | Headless CoPro timeline projection, ordering, duration, and viewport math. |
| `copro-ui` | `@inneranimalmedia/copro-ui` | needs-review | Mobile-first creator UI for CoPro with preview, timeline, direct manipulation, edit tools, media tray, transport, … |
| `financial-analytics` | `@inneranimalmedia/financial-analytics` | classified | Provider-neutral financial analytics contracts and adaptive presentation for merchant, SaaS, and service businesse… |
| `geaux` | `@inneranimalmedia/geaux` | classified | Geaux, your senior engineering partner: a portable plugin for AI coding agents, and a command-line coding partner. |
| `iamscene` | `@inneranimalmedia/iamscene` | needs-review | Portable scene v1 runtime and verified file interchange; experimental IAMScene v2 multi-scene authoring model, ind… |
| `primetech-procedures` | `@inneranimalmedia/primetech-procedures` | classified | Versioned PrimeTech production procedures, packaged AgentSam skills, authorized SAM operation orchestration, creat… |
| `runtime-protocol` | `@inneranimalmedia/runtime-protocol` | classified | Portable agentsam.runtime.v1 contracts, account-scoped connection selection and pluggable execution adapters. |
| `theme-contract` | `@inneranimalmedia/theme-contract` | needs-review | Portable provider-neutral theme preview registry and composition contracts |
| `theme-plain-jane` | `@inneranimalmedia/theme-plain-jane` | needs-review | Legacy editorial journal and photography reference; not the canonical CMS starter or default theme. |
| `theme-scenes` | `@inneranimalmedia/theme-scenes` | classified | Cross-product creative scene composition contracts, reusable scene templates and a CMS-compatible portable rendere… |

Packages may be public distributions, shared implementation, local application dependencies, or infrastructure. Directory placement alone does not define the intent or distribution status. The package catalog is a projection, not the platform products catalog or install-state authority.

## Ownership and verification

- Setup: [capability install planner](../contracts/capability-install-planner.md)
- Workflow entrypoints: [CLI workflows](AGENTSAM-CLI-WORKFLOWS.md)
- Portable apps: [application contract](../architecture/AGENTSAM_APPLICATION_CONTRACT.md)
- Product taxonomy: [portfolio ADR](../adr/ADR-0003-product-portfolio-and-package-taxonomy.md)
- Account and machine credentials: [environment vocabulary](../contracts/environment-vocabulary.md)
- Release readiness: [delivery closure](../standards/DELIVERY_CLOSURE.md)
