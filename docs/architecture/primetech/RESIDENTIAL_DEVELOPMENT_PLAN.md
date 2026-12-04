# PrimeTech / CAD Creator — Residential Development Product Plan

**Date:** 2026-12-03
**Status:** Proposed requirements and ordered implementation batches; no new runtime capability is claimed by this document.
**Product owner:** SDK CAD Creator / PrimeTech.
**Related:** [CAD Studio PRD](../../prd/PRD-agentsam-cad-studio.md), [existing implementation waves](IMPLEMENTATION_WAVES.md), [capability matrix](CAPABILITY_AND_ACCEPTANCE_MATRIX.md), [portable editor contracts](PORTABLE_EDITOR_CONTRACTS.md). The separate agentsam-cad-machinery repository owns specialized machinery and production case studies under its docs/OWNERSHIP.md; do not migrate or duplicate its implementations as part of this plan.

## 1. Outcome and first release boundary

The product must enable a user to start with a blank or imported residential project, author and revise measurable geometry, organize semantic building information, inspect coordinated views, produce drawings and schedules, and export a traceable package for professional review. A model viewer, scene viewer, template gallery, isolated kernel operation or rendering is not sufficient. The default opening experience is a project/design workspace, not a world scene. Visualization and robotics remain optional contextual workspaces.

The first release is an editable, documented single-family residential design project, not an autonomous architect, complete MEP/structural solver, contractor platform, or permit certification service. Users can enter at any project stage. Professional engineering, jurisdiction-specific requirements, field verification and approvals remain distinct from software validation.

### Users and practical journeys

- Homeowner / designer: define spaces, compare concepts, revise plans, inspect dimensions and review a coordinated design.
- Architect / drafter: import or create geometry, set levels, edit elements, annotate views, compose sheets, exchange files and track revisions.
- Engineer / consultant: inspect source-linked models, add discipline references and issues, review geometry and technical deliverables without overwriting another discipline's authority.
- Builder / estimator: open issued drawings, inspect schedules and traceable quantities, identify revisions, record questions.
- AgentSam: invoke the same authorized commands as the UI; propose diffs, show sources, obtain approvals where required, produce receipts; never silently modify approved revisions.

## 2. A–Z lifecycle and project deliverables

These are logical project sections, not mandatory folders, separate apps or database tables. Requirements vary by project and jurisdiction. Each deliverable has status (not started, draft, review, issued, superseded, not applicable), owner/discipline, source revision and applicable review gate; external approvals are recorded as evidence, not synthesized.

| Stage | Scope and outputs | Owning surface / initial boundary |
| --- | --- | --- |
| A Initiation | Charter, stakeholders, scope, budget, dates, risk, decisions | Projects / Work; linked brief |
| B Property | Parcel, ownership/title references, restrictions, easements, zoning, utilities | Projects / Work; external source references |
| C Survey | Boundary/topographic survey, existing conditions, geotechnical and environmental references, photos | CAD site workspace; import/reference |
| D Feasibility | Buildable area, constraints, options, cost/schedule ranges and feasibility report | Projects + CAD; sourced assumptions |
| E Program | Room requirements, areas, adjacency, accessibility needs, room data sheets | CAD program/schedule + documents |
| F Spatial studies | Bubble, adjacency, zoning, stacking, circulation, spaghetti, furniture and access diagrams | CAD analysis + Design Canvas |
| G Concept | Sketches, massing, alternatives, materials, precedents and renderings | CAD/SamSketch/Design Canvas/IAMScene |
| H Schematic | Site/floor/roof plans, elevations, sections, dimensioned concept, area schedule | CAD |
| I Architecture | Levels, grids, semantic walls/rooms/openings, floors, roofs, stairs, assemblies, finishes | CAD/BIM |
| J Structure | Foundation/framing models, loads and design criteria, engineering reports, connection details | CAD discipline references; engineering adapters only when verified |
| K Mechanical | HVAC layouts, equipment/duct schedules, ventilation, diagrams and calculation references | Systems workspace; no invented sizing |
| L Electrical | Power/lighting plans, panel schedules, single-line diagrams, low-voltage references | Systems workspace; no invented engineering |
| M Plumbing | Water/drainage/vent plans, fixtures, risers, equipment and system references | Systems workspace; no invented engineering |
| N Civil | Survey, grading, drainage, utilities, access, earthwork and site details | Site workspace; specialist review |
| O Landscape | Planting, hardscape, irrigation, outdoor lighting and schedules | Site/landscape |
| P Interiors | Furniture, kitchen/bath, millwork, finish plans, elevations, FF&E | CAD/interiors + Design Canvas |
| Q Analysis | Circulation, adjacency, clearance, clashes, daylight, energy, drainage, performance reports | Analysis; deterministic measured outputs first, validated specialist engines later |
| R Documents | General, site, architectural and discipline drawing sheets, plans, sections, elevations, details, schedules | CAD documentation |
| S Specifications / estimates | Material specifications, BOM/BOQ, measured takeoffs, sourced prices/allowances, estimates | CAD quantities + documents/sheets |
| T Approvals | Permit submissions, corrections, review history, externally issued approvals | Projects / Work / Workflow Studio |
| U Procurement | Bid packages, contractor/supplier quotes, scopes, contracts and orders | Projects / Work; no automatic purchasing |
| V Preconstruction | WBS, schedule, dependencies, site logistics, inspection plan | Projects + Workflow Studio |
| W Construction | Progress, milestones, field photos, daily logs and costs | Projects / Work; linked records |
| X Administration | RFIs, submittals, shop drawings, change orders, inspections, punch lists | Projects / Work / Workflow Studio; link to drawings |
| Y Handover | Record drawings/model, commissioning, manuals, warranties, final accounting and occupancy record | CAD deliverables + Projects |
| Z Operation | Asset inventory, maintenance, repairs, warranties, renovation and record updates | Projects / Work; optional model-linked operations |

### Coordinated drawing/document families

Support an extensible drawing index with identifiers, title, discipline, revision, paper size, scale, view references, status and issue history. Example disciplines: G general; C civil/site; A architectural; S structural; M mechanical; E electrical; P plumbing; L landscape; ID interiors. Identifiers are conventions, not universal requirements.

Architectural first-release target: cover/index, site reference, floor plans, roof plan where supported, elevations, sections, dimensioned details, door/window and room schedules, materials and quantities, review notes. Specialist drawings and specifications require verified source models or explicit imported documents; no fake pages generated merely to fill an index. Specifications include assemblies, openings, finishes, equipment and relevant construction requirements; costs are sourced or clearly marked estimates.

## 3. Usable interface — mandatory first

### Project entry and workspace shell

- Project gallery: Create, Open/import, recent projects, source/format and revision indicators; blank project works without an AI prompt or template. Restore the last valid active project/view.
- Primary project toolbar: project name and revision, save/status, undo/redo, import/export, units, help; compact contextual discipline menus; keyboard shortcuts discoverable. Do not hide basic drafting behind a world viewer.
- Left project browser: Building > levels; Views > plans/elevations/sections/3D; Drawings/sheets; schedules; references; analyses; issues. Search/filter, expand/collapse, select/reveal, create/rename/remove supported items, context actions. Object tree selection synchronizes with viewport.
- Center: dockable 2D, 3D, Split and drawing sheet views; tabs for open views; fit selection, zoom/pan, camera controls, grid/snap and scale; preserve active tool and viewport independently. Use existing native and imported-source distinction.
- Right contextual inspector: properties, dimensions/units, source and revision, constraints, materials, relationships, layer/visibility and validation; show only valid editable fields; explain unavailable operations.
- Bottom: compact status bar with units, coordinates, zoom, snap, active selection; expandable issues, measurements, quantities and operation results, not permanent oversized chrome.
- AgentSam conversation through existing host/Side Stage integration; no duplicate global shell. Mobile: review/inspect and supported compact authoring; desktop is precision-authoring baseline. Keyboard focus, theme tokens, accessible labels and recoverable errors required.

### Contextual tool families (do not show inactive controls as implemented)

| Workspace | Primary commands and panels |
| --- | --- |
| Draft | Select/multiselect, line/polyline/rectangle/arc, move/copy/rotate, offset/trim/extend, snaps, coordinates, dimensions, annotation, layers; native sketch constraints where supported |
| Build | Levels, walls/spaces, openings/doors/windows, floors/roofs/stairs, assemblies and object library; properties and references |
| Model | Precision solids, features, parametric edits, materials, section planes, source inspection; retain existing mechanical tools |
| Site | Survey/reference layers, terrain, boundaries, contour and site objects; measured coordinates; no inferred survey |
| Systems | Discipline visibility, equipment/symbols, ports/connectors, technical system diagrams, references and coordination |
| Analyze | Circulation, spaghetti, adjacency/clearance, measured area/volume, conflict and issue views; other analyses capability-gated |
| Document | Views, plans, elevations, sections, annotation, sheet composition, schedules, revision/index and exports |
| Visualize | IAMScene-linked renderings, lights, cameras, walkthrough and scene assets; explicitly derived, never model authority |
| Manufacture | Existing CAM and robotics tooling remains available in relevant projects, not default residential navigation |

## 4. Diagram and analysis product requirements

Use shared diagram primitives where feasible (nodes, edges, ports, labels, styles, grouping, geometry references, undo and export). Do not force every diagram into executable WorkflowGraph. Workflow definitions remain the Workflow Studio authority, with non-executable diagrams represented as typed project artifacts. Use stable element IDs and revision references for spatial/system diagrams.

| Diagram | Home | Required behavior |
| --- | --- | --- |
| Flowchart | Design Canvas / Workflow Studio | Editable shapes, decisions, labeled connectors; explicit conversion to executable steps, not automatic execution |
| Swimlane | Workflow Studio | Assignments and handoffs grouped by agent/human/system; view of existing graph; no duplicate run records |
| Value stream | Workflow Studio / industrial analysis | Cycle/wait time, units, data source, bottlenecks and scenario comparison; use real ledger or imported data |
| SIPOC | Design Canvas / Projects | Structured suppliers, inputs, process, outputs, customers; linked planning artifact |
| Spaghetti | CAD Analyze | Draw or import observed/planned paths over a scaled plan, route IDs, categories, units, segments, measured length, repeat counts, compare scenarios and export; label simulated vs observed data |
| PFD | CAD Systems | Symbol library, equipment IDs, ports, connector direction, labels, properties, validation and model references; not a P&ID certification or sizing engine |
| Workflow | Workflow Studio | Existing graph, capabilities, triggers, conditions, approvals, run history, errors and outputs |

Other spatial diagrams: room adjacency/bubble, zoning, circulation, stacking, access, clearance and site movement. Additional technical types: electrical single-line, plumbing riser, system topology and P&ID; introduce only with typed semantics, suitable symbols and validation. Do not conflate visual connectivity with solved engineering.

## 5. Source ownership and implementation invariants

- Preserve account-owned Projects as the master project spine, CAD project data as design authority, asset registry as bytes/provenance authority, WorkflowGraph and run ledger as execution authority. No parallel catalog or new project tables as a default.
- Inspect and reconcile app shared/cad contracts and SDK cad.project.v2 before introducing fields. Existing v2 geometry, modules, views, sheets, outputs, receipts, revisions and professionalReview plus protocol/cad/v2 schemas are the starting point. Extend narrowly with versioning and compatibility only where an audited gap requires it.
- A native semantic object, externally editable native source, reference-only mesh and render are different source classes. Preserve originals, format, units, coordinate transforms, source IDs, permissions and round-trip limitations. Never misrepresent a derived GLB as editable BIM.
- CAD Creator UI stays in apps/cad-creator; share appropriate workbench components in packages/agentsam-workbench; do not import Local Studio internals. SDK operations are portable and provider-neutral. Specialized native execution may graduate to CAD Machinery only after ownership/provenance audit and compatibility proof.
- Reuse existing IFC inspect/edit/validate/diff, OCCT/native sketch, FreeCAD/OpenSCAD, drawing/schedule/takeoff and delivery profiles after verifying bound handlers. A capability definition, binary discovery or empty generated file is not evidence of operation support.
- UI and AgentSam use the same operation authorization, command validation, undo policy and revision checks. Avoid external monolith service bindings for portable SDK design.
- Each derived view, sheet, schedule, analysis, scene or package records project ID, source revision, element IDs as appropriate, operation/engine version, units, inputs, results and receipt. Geometry edits invalidate affected dependent outputs; cross-discipline changes require review. Never silently mark issued documents current.
- Preserve professionalReview safeguards (permitReady/sealed false in existing v2); qualified review and actual external approval are distinct records. No unsupported compliance, engineering, cost or performance claim.

## 6. Proposed ordered implementation batches

These are CAD product outcome batches, not a replacement for the shared editor W00-W07 program. First reconcile each existing W-wave and overlapping branch as working / partial / unavailable. Reuse completed work and record evidence instead of restarting. Each batch is a bounded PR; dependencies refer to verified exits, not green placeholders.

| Batch | Scope / owner | User-visible exit | Depends |
| --- | --- | --- | --- |
| R00 Inventory & baseline | SDK CAD + Machinery; W00 | Command/source/branch inventory with real vs partial vs absent; installed host and known sample opened; prioritized gaps | — |
| R01 CAD usable shell | SDK CAD + workbench; W01/W02 | Create/open blank/import project, project browser, view tabs, 2D/3D/Split, contextual toolbar and inspector, save/reopen, errors | R00 |
| R02 Precision authoring | SDK CAD + native adapters; W02/W04 | Draw/edit supported primitives and native walls, dimensions, snaps, numeric input, selection, transforms, layers, undo/redo, unit-safe save/reopen | R01 |
| R03 Residential BIM | SDK CAD + machinery | Levels, spaces/walls/openings, validated floors/roof/stairs where backed, assembly/material properties; native/IFC source classification and semantic round-trip | R02 |
| R04 Views & documentation | SDK CAD + machinery | Model-derived plans, sections, elevations and details, dimensions, sheet composer, title block, drawing index, source revision, vector/PDF export | R03 |
| R05 Schedules & quantities | SDK CAD + document/spreadsheet hosts | Room/door/window/material schedules, element-linked takeoff, units, exclusions, CSV/document export, sourced cost inputs | R03, R04 |
| R06 Site & spatial analysis | SDK CAD + machinery | Scaled reference import, site/room context, adjacency, circulation/spaghetti path editing, measured distances, scenario comparison, reports | R02, R03 |
| R07 Systems & technical diagrams | SDK CAD + shared diagram primitives | PFD/electrical/plumbing diagram authoring with ports and symbols, stable model references, connectivity checks and issue list; discipline references | R03, R04 |
| R08 Coordination & review | SDK CAD + Projects + machinery | Import discipline models, overlay/filter, compare revisions, validate supported clashes/clearances, assign issues, review/approve/issue package; unsupported analyses explicit | R04–R07 |
| R09 Visualization & case study | IAMScene + CAD Machinery; W06 | Revision-linked scenes, cameras, render, walkthrough from approved design; DreamHouse source remains intact | R03, R04 |
| R10 Project lifecycle integration | Projects/Work/Workflow Studio | Linked program, requirements, decisions, estimates, permit-review records, procurement, RFIs, change orders, construction and handover document templates; real approvals and history | R04, R05, R08 |
| R11 Delivery & release | SDK + machinery; W07 | Standalone and hosted install proof, export/import packages, recovery, permission tests, representative end-to-end project and accepted release | R01–R10 as scoped |

### First implementation sprint (R00–R02)

1. Start with existing EngineeringWorkbench.tsx, CadCreatorApp.tsx, Canvas2D.tsx, Viewport3D.tsx, NativeSketchCanvas.tsx, CadProjectGallery.tsx and CadSourceInspector.tsx; map real handlers, modes, read-only states, persistence and existing native operations.
2. Reuse verified work from current CAD branches, including source-project persistence, quick-add/templates and provider-operation alignment; inspect actual commit diffs before adopting. Do not rework unrelated models/creative features.
3. Fix workflow of Create -> blank project -> select units -> open plan -> add and edit real geometry -> precise input -> undo/redo -> save -> reopen -> inspect same revision. Keep native vs imported selection and operation gating obvious.
4. Replace navigation emphasis on generic world/robotics views with project browser and drawing/model tabs while preserving access to existing functionality. Add real menus only for commands with known handlers; disabled commands explain requirements.
5. Demonstrate one complete residential floor-plan authoring journey. If a required geometry tool is absent, implement that vertical slice through the existing domain operation and test it; no fixture edits or cosmetic-only completion.

### End-to-end acceptance project

Use a new clearly labeled synthetic two-level residence test project, separate from the real DreamHouse project (adopt DreamHouse only with its source owner and revision intact). Include a known measurement fixture (e.g. one rectangular room 12 ft by 10 ft, expected area 120 sq ft before exclusions). User creates or imports it, sets units/levels, edits geometry, adds a door/window, inspects 2D/3D, saves and reopens, derives a plan, elevation/section as supported, composes a sheet, derives schedules/quantities, adds circulation routes, changes a wall and verifies output staleness, exports review package and reopens its manifest. Validate known route lengths, unit conversions, IDs and revision links. Compare actual output contents, not merely file existence. No permit-ready claims.

### Acceptance per batch

- Record repository/head, files touched, supported commands, authoritative source, engine/provider, version, permission and known limitations. Link existing evidence instead of duplicating it.
- Focused unit/contract tests plus actual app-host click-through; create, edit, select, undo/redo, save/reload and export where applicable. Verify mobile/compact review and desktop precision where touched.
- Test negative cases: unauthorized account, imported read-only source, missing native provider, invalid geometry, stale revision, failed export and recoverable persistence errors.
- Real output validation with units, dimensions, semantic IDs, manifests and revision links; distinguish test fixture, synthetic project, imported source and production artifact.
- For analysis, label observed/manual/simulated inputs and assumptions; for engineering, flag missing licensed review. No fictional data in live projects.
- Do not report shipped before accepted installed/hosted build and applicable release proof. Use repository delivery closure rules and focused test evidence; no new screenshot automation or QA runner is a dependency of this plan.

## 7. Definition of usable vs professional-ready

**Usable authoring milestone:** R00–R02 proven on actual application host. An ordinary user can create, modify, measure, save, reopen and inspect a real project without needing the assistant or a scene viewer.

**Residential design/documentation milestone:** R03–R06 proven, coherent semantic model, sheets, schedules, quantities and measurable spatial study with revision-aware outputs. This is the first substantive design offer.

**Coordinated multidisciplinary review milestone:** R07–R09 proven within supported discipline scope and verified adapters. References, issues and review packages are honest about limitations.

**Lifecycle integration and release:** R10–R11 connect the design artifact to existing Projects/Work/Workflow and portable delivery. This does not mean every A–Z specialty or external approval has been automated. Additional engineering capabilities require independent proof and qualified review.

## 8. Non-goals and decisions pending

No replacement geometry kernel, second asset registry, new monolith, independent database per discipline, mass template upload, cosmetic world redesign, automatic construction operations or invented specialist calculations. Do not redesign unrelated studios to finish the first CAD sprint. Preserve existing installed identity and compatibility; PrimeTech is the umbrella product direction, CAD Creator is the current app name. Branding/rename, exact discipline scope, commercial packaging and specialist engine choices remain owner decisions. No implementation batch is authorized merely by adopting this plan.
