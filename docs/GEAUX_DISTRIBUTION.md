# Geaux — canonical distribution and release contract

Status: implementation candidate on PR #1258; not published, deployed or end-to-end qualified.

## Architecture

The source of truth is the existing agentsam-geaux skill in skills/agentsam-geaux, including the original engineering constitution and five reference files. Sixteen specialized disciplines augment that source, including software-verification-and-validation (which encompasses release acceptance). The SDK skills catalog resolves all fifty-nine references. The npm build projects exactly those bytes into plugin skill files. Generated distribution copies are not independent authored skill definitions and must not be edited directly.

```text
skills/agentsam-geaux/ (canonical)
    + SDK skill catalog -> agentsam exec --skill geaux
    + packages/geaux prepack -> @inneranimalmedia/geaux
        + geaux CLI -> matching AgentSam SDK CLI -> existing runtime/ACP
        + plugin.json + .codex-plugin/plugin.json + skills -> plugin host
```

No new runner, scheduler, D1 tables, provider credentials, profile model settings or per-specialist tool policies. The original identity remains independent of the execution configuration; agent controls and privileges belong to authenticated account policy and the selected runtime. The generated portable plugin includes one principal skill and fifty-two specialty projections from the catalog. The existing ChatGPT Geaux plugin may preserve artwork and host-specific presentation in its guarded update; executable access is still provided by an installed and authorized AgentSam connector. npm installation cannot install or authorize a ChatGPT app, host an MCP server, or provision its backend. Reuse the existing service and connector rather than duplicating them.

## Consumer journey

```sh
npm install @inneranimalmedia/geaux
npx geaux doctor
npx geaux --prompt "Inspect this repository, implement the repair and prove the real result"
npx geaux skills --list
npx geaux skills software-architecture
npx geaux skills executive-skill-index
npx geaux skills --references
npx geaux plugin-path
```

The package depends on the AgentSam SDK. The CLI checks matching core and reference bytes through the SDK's actual skill catalog, then invokes the SDK executable without shell interpolation or model/policy overrides. A deliberately curated user-local SDK skill can override the builtin through the existing documented resolver. The doctor checks packaging parity, not a live model or account. Existing run subcommands delegate to ACP and preserve the prior PR's limitations. See GEAUX_MULTI_AGENT.md.

## Evidence and remaining release gates

- Existing Geaux fixture tests run against exact SDK skill modules and the expanded reference catalog: four pass.
- Standalone distribution tests: two pass; one principal and fifty-two specialty skill files, no standalone release-acceptance definition, 59 exact canonical references, core profile manifest remains authority-neutral.
- Pack tarball inspected and unpacked CLI help/reference path verified. No live credentials or user home mutation.
- npm registry reports SDK 2.6.19 as latest during this work; the PR's SDK specifies 2.6.20. The matching SDK must be merged, qualified, versioned and published before releasing Geaux 0.3.0. If that SDK version changes, update the dependency floor and prove content parity.
- Run full SDK CI, release-train and package gates on the integrated revision; verify an independent clean install with the published SDK; authenticated real coding turn and ACP child execution; ChatGPT connector authorization and actual tool effect. Preserve existing known ACP gaps; do not imply they are completed by packaging.
- Owner-authorized npm publish after artifact proof. No npm publication, live database mutation, authentication changes or deployment was performed by this packaging change.

The principal core is intentionally concise. It routes executive work through a selector of thirty-six independent procedures rather than injecting a handbook. Architecture, maintainership and delegation are separate procedural skills; AgentSam-specific invariants are a reference only. Single-reference CLI retrieval is implemented for reading, not a new independently registered execution command.
