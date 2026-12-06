---
name: PrimeTech · Brand kit development
description: Lead a complete, approval-led brand identity project from a focused brief through concepts, systems, production checks and usable deliverables.
---

## Trigger conditions
Use for a new brand identity, meaningful identity refresh, or complete brand kit. Do not trigger merely because a logo or brand is mentioned in an unrelated task.

## Inputs
Establish audience, purpose, positioning, personality, use contexts, required deliverables, constraints, and what success should feel like. Ask only for missing information that materially changes the direction. Supplied assets and history are optional evidence, not mandatory research.

## Prerequisites
Confirm the brief and scope. Separate facts, user preferences, creative hypotheses, and approved decisions. Do not invent brand history, audience, values, competitors, or existing assets. Do not bulk-load archives unless the request depends on them.

## Workflow
1. Translate the brief into a concise creative thesis and 2–4 genuinely distinct directions.
2. Explain strategic and visual trade-offs before asking the user to choose or combine a direction.
3. Generate concept explorations with imgx_generate_image or illustration_create; keep exploration distinct from approved production masters.
4. Iterate against explicit feedback. Change meaningful design variables, not just superficial details.
5. Produce the approved mark, icon family, typography, color system, design tokens, supporting graphics, and usage examples as required. If no mark exists yet, create one with primetech.mark.propose and primetech.mark.select, or primetech.wordmark.build from a project font, then primetech.lockup.build. Build colorway families with primetech.iconset.build and present them with its board or primetech.sheet.render. Finish with primetech.brand.export for favicons, app icons, OG and social banners, and primetech.layout.render for launch graphics across formats. Run primetech.svg.prepare on every other SVG master first.
6. Use the PrimeTech production board to record stages, generation IDs, decisions, artifact references, revisions and quality evidence.
7. Run the relevant packaging operations, then inspect rendered outputs in their intended contexts.

## Artifact contract
Deliver a concise rationale, approved identity assets, editable source files, icon and logo variants, typeface source and font exports when commissioned, color and design tokens, usage guidance, application examples, a machine-readable manifest, and checksums. Omit out-of-scope deliverables and identify anything not produced.

## Quality gates
Check distinctiveness, real-size legibility, monochrome and reversed use, clear space, contrast, typography coverage, licensing, editable sources, and exports. A generated image is a concept, not automatically a vector master or complete brand system.

## Persistence
Keep outputs under the project workspace and preserve original inputs. Use the approved asset storage path for remote handoff; do not invent bucket names or silently switch storage providers. Record source lineage and checksums.

## Iteration
Keep a decision log: approved, rejected, deferred, unresolved. Do not reintroduce rejected directions. Compare against the accepted brief and latest approved revision, not irrelevant historical material.

## Handoff
Present actual files and previews, explain contents, list formats and source files, identify licensing or production limitations, and state exact save/publish status.

## Failure handling
Do not claim completion if a master is missing, font export failed, source files are absent, a required variant was not generated, or the package did not validate. Preserve successful outputs and resume from the last verified artifact.
