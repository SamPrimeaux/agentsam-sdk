# Lane 8 cross-surface acceptance checklist (2026-12-20)

Base: `dc267bc32`. Branch `swarm/lane8-release-20261220` could not be
created (sandbox denies the worktree HEAD lock), so all work and evidence
below are on the detached HEAD at `dc267bc32`.

## Contract conformance (shared envelopes, no divergent lanes)

| # | Item | Result |
| --- | --- | --- |
| 1 | Seed operations validate against `protocol/sam/operation.schema.json` (9 ops) | PASS |
| 2 | `buildSamResult` ok+failed outputs validate against `protocol/sam/result.schema.json` on all lanes (local, remote, sandbox, platform, mcp) | PASS |
| 3 | `createErrorEnvelope` output validates against `protocol/errors/error-envelope.schema.json` (schema_version 2) | PASS |
| 4 | `src/sam/os.js` + `src/sam/client.js` delegate to canonical `buildSamResult` | PASS |
| 5 | Lane vocabulary in schema matches `packages/agentsam-contracts/src/operations.ts` | PASS |
| 6 | `Sam unreliable describe()` shape documented as metadata, not a result envelope (intentional, unchanged) | PASS (by inspection) |

Command: `node scripts/verify-operation-conformance.mjs` →
`verify-operation-conformance OK (5 checks)`

## Production-equivalent build

| # | Item | Result |
| --- | --- | --- |
| 7 | `node scripts/verify-package.mjs` | PASS after lockfile resync (see 7a) |
| 7a | `package.json` 2.6.23 vs `package-lock.json` 2.6.21 drift (pre-existing on HEAD) | FOUND + FIXED via `npm install --package-lock-only` (version sync + 2 workspace stanzas) |
| 8 | `node scripts/verify-pack.mjs` | PASS — `pack-check OK @inneranimalmedia/agentsam-sdk@2.6.23 · 2655 files · no nested node_modules · no build junk` |
| 9 | Contracts build + tests (`@inneranimalmedia/agentsam-contracts`) | PASS — 50 pass, 0 fail |
| 10 | Errors runtime tests (`@inneranimalmedia/agentsam-errors`) | PASS — 43 pass, 0 fail |
| 11 | Registry contract tests (`test/registry/registry.test.mjs`) | PASS — 2 pass, 0 fail |

## Signing / notarization / store

| # | Item | Result |
| --- | --- | --- |
| 12 | Signing/notarization prep documented, no submission claims | PASS — `docs/release/SIGNING_NOTARIZATION_PREP_2026-12-20.md` |
| 13 | No Store submission performed or claimed | PASS (nothing submitted) |

## Open / out of scope

- Full `verify:registry` + release-train gates not run (time-boxed; unaffected by this lane's files).
- Finding for registry lane: running `test/registry/registry.test.mjs` regenerates `protocol/registry/universal-catalog.v1.json` and the two `migrations/d1/generated/20261123_*_seed.sql` files (version stamp churn); restored to HEAD, left for the owning lane.
- Desktop `verify:desktop` smoke not run (Vite desktop build; no native artifact to sign).
- Branch creation to be retried outside the sandbox; changes are: `scripts/verify-operation-conformance.mjs` (new), `package-lock.json` (resync), two docs.
