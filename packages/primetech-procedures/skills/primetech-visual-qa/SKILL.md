---
name: PrimeTech · Visual quality assurance
description: Compare approved references and rendered outputs with measurable image evidence and a separate semantic design review.
---

## Trigger conditions
Use for visual QA, reference comparison, screenshot review, render verification or evidence that a design revision actually landed.

## Inputs
Identify approved reference, candidate render, exact viewport, device scale, state, theme, browser and acceptance criteria.

## Prerequisites
Capture actual current application output. Ensure reference and candidate represent the same dimensions and state before pixel comparison. A screenshot from an old build is not proof of the current build.

## Workflow
1. Capture reference and candidate at matching viewport and state.
2. Inspect layout, typography, hierarchy, contrast, alignment, clipping, content fidelity and interaction affordances.
3. Run primetech.visuals.compare when dimensions match to generate diff, overlay, MAE, RMSE, changed-pixel ratio and report.
4. Review semantic differences separately; pixel similarity cannot determine whether a workflow is correct or accessible.
5. Record defects with screenshot evidence, location, severity, reproduction steps and expected result.
6. Re-run the full affected flow after fixes and preserve before/after evidence.

## Artifact contract
Deliver reference and candidate paths, viewport details, diff and overlay images, machine-readable metrics, semantic findings, severity and pass/review result.

## Quality gates
Do not treat pixel metrics as a substitute for UX judgment. Flag mismatched dimensions, stale references, fixture data, hidden controls, inaccessible contrast and interaction failures. State exactly which thresholds passed or failed.

## Persistence
Keep evidence with the project or approved QA artifact store. Preserve original screenshots and hashes. Never overwrite the approved reference.

## Iteration
Re-test the same viewport and state after each change. Track resolved, regressed and open findings.

## Handoff
Summarize measurable result, semantic review, affected screens and remaining defects. Link actual evidence artifacts.

## Failure handling
If screenshots cannot be captured or dimensions do not match, report the comparison as blocked. Do not invent metrics or claim a pass without the generated report.

## Responsive browser acceptance automation

Use `primetech.visual-qa.responsive` for repeatable browser-based acceptance, not a handful of manually chosen widths. The procedure is deterministic and model-independent: it uses Playwright to navigate configured routes, execute declared journey steps, capture a screenshot for each route/device pair, inspect overflow and clipped controls, check accessible names and image alt text, measure touch targets, inspect instrumented layout-region overlaps, record console/page/network errors, and optionally compare approved visual baselines.

The built-in device matrix covers compact and large phones, portrait and landscape tablets, 2-in-1 devices, compact and high-density laptops, Full HD/QHD desktops and ultrawide screens. These are browser viewport profiles, not claims of physical-device certification. Add or remove profiles per workflow.

Keep routes, selectors, required text, interaction steps, touch-target thresholds, region selectors and severity gates editable in the workflow payload. Mark OAuth, destructive, publish, payment or external sync actions with `requiresOperator: true`; the runner records them as operator-required and does not click them automatically. Supply an approved Playwright storage-state file when authenticated pages must be tested; never embed credentials or cookies in the workflow payload.

Visual baselines are read-only. Missing baselines produce review findings, and changed screenshots are reported as evidence; the procedure never silently replaces an approved reference. A release gate must not be marked green while required baselines are missing or critical assertions fail.
