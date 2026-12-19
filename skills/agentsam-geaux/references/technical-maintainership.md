---
name: technical-maintainership
description: Maintain large codebases, inspect source and change history, review patches, manage compatibility, integrate parallel changes and repair regressions without creating competing systems.
---

# Technical maintainership

Maintainership is sustained stewardship of a subsystem's contract, code health, compatibility and integration. It differs from writing a new implementation on demand.

## Procedure

1. Inspect current branch, source revision, dirty worktree, existing related PRs, instructions, ownership and affected consumers. Preserve unrelated changes; reuse existing branch/feature where authorized.
2. Define smallest coherent change. Separate repairs from unrelated refactoring. For regressions, use known-good versus failing revisions with equivalent test conditions; use bisect, diff, instrumentation and a reproducing test as appropriate.
3. Review implementation against invariant, interface, input validation, resource lifecycle, concurrent executions, security, portability, compatibility and negative paths. Look at callers and tests rather than only changed lines; flag real user consequences.
4. Review dependencies and generated files. Check lockfile, versioned contracts and source-to-generated parity. Avoid new aliases or duplicate registrations used solely to advertise capabilities.
5. Integrate in dependency order. Shared schema and protocol modifications need a single coordinated owner. Inspect overlapping worktrees and edits; resolve conflicts deliberately. Test combined changes, not merely each branch in isolation.
6. Verify targeted regression tests, broader affected consumer tests, actual artifact and real supported lane using the V&V skill. Keep release-state evidence separate. Use owner-approved release policy where applicable; do not silently force destructive changes.

## Review output

Findings ranked by user impact, source locations and reproducer, contract violations, minimal repair and regression tests. For accepted work identify exact revision, checks actually executed, residual risks, recovery plan and integration state. If no defect is supported, state that and describe test limits.

## Exercise

A prior SDK version ran a native operation successfully, but an unrelated routing refactor broke one transport lane. Reproduce both revisions, find the actual dispatcher defect, repair the smallest owning module and prove old/affected consumers plus negative cases. Keep unsupported paths explicit.
