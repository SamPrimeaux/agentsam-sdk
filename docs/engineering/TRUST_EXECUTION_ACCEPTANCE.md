# Trust, credentials and execution settings — integration evidence

Status: implemented and locally verified in scoped suites; **not release-ready**.
Base: `335af32ee` (origin/main at start). The original dirty main worktree was not modified.

## Canonical authorities

- Identity: `packages/identity/src/core/studio-credentials.js` owns account/service credential issuance, hash-only storage, subject validation, scope checks, expiry, staged rotation and revocation.
- Vault: `packages/agentsam-vault` plus the existing Local Studio host and ASRust adapter. CLI machine custody uses random OS-protected root material; legacy machine-derived records are read-only. New local writes fail closed without supported protected custody.
- Runtime: existing terminal instances, connections and sessions, account policy, machine and runtime adapters. See [execution environments readiness](EXECUTION_ENVIRONMENTS_READINESS.md).
- Spending: existing account policy and ACP run-tree event journal. New events carry server-resolved authenticating credential IDs; observed client-reported costs are not settled billing and never release reservations.

## Affected endpoints

- Existing `GET/POST /api/vault/credentials`, `POST /api/vault/credentials/:id/rotate`, `DELETE /api/vault/credentials/:id`, `GET /api/vault/credentials/capabilities`: owner/admin authorization, bounded expiry defaults and explicit scopes, no-store, staged rotation, no fake credential budgets.
- Additive projections under the existing authority: `GET /api/vault/credentials/access` and `GET /api/vault/credentials/subjects`.
- Existing `/api/vault/services?inventory=all`, `/api/vault/secrets`, `/api/vault/secrets/:id/test`, `/api/vault/unwrap`: truthful eligibility, admin/origin checks, no unsafe active-name overwrites, deploy hooks refused for read-only verification, native-only unwrap.
- Existing `/api/sdk/provider-credentials/resolve`: browser requests refused, scoped inference-only keys cannot export raw upstream credentials; full-account keys are the compatibility lane, and platform role/credential verification is still required.
- Existing ACP spend reserve/record/get: authenticated credential attribution, duplicate observation resistance, account/session policy remains the enforcement authority.
- Existing hosted terminal connect, terminal runtime and close paths: account terminal policy and refusal of unsupported workload constraints, confirmed closure only.

## Local verification receipts

- Final integrated run across 13 test files: 152 passed, 0 failed, 0 skipped. Worker entry point syntax and `git diff --check` passed.

- CLI credential lane: 70 focused regression tests passed; synthetic macOS Keychain write/read/delete via stdin.
- CLI model/rendering lane: 29 focused tests passed, including selector input and viewport.
- Real PTY: `python3 test/acceptance/protected-selector-pty.py` (132×65 → 48×30; no plaintext canary echo/history/line/dispatch; cancelled).
- Identity and spend: 58 focused credential administration, delegated issuance, scope, rotation and atomic ACP spend tests passed.
- Native provider credential handoff: 13 focused tests passed before final integration.
- Runtime/terminal lane: 66 backend + 4 execution-environment projection tests passed.
- Settings package typecheck/build and workbench build passed. Synthetic Playwright acceptance at 1600×900 and 390×844 verified cancel/mint/one-time receipt, staged rotation, revoke cancellation, duplicate vault guard, custody distinctions, service eligibility, role deny and overflow. Reproduce using `CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node apps/local-studio/scripts/acceptance/trust-settings.mjs`.
- Actual private ASRust WASM local acceptance: PASS. Artifact SHA-256 `413b998c35e076b45255c5008033e091a2cadc1c0489f57cb7d82959b1728a20`, supplied by existing ASRust release-main worktree (source 905ba5b; artifact not rebuilt). Temporary fixture D1, generated TypeScript codec and synthetic root/credentials only: scoped provisioning, encrypt/decrypt, AAD, cross-account/wildcard rejection, legacy coexistence and read after write opt-out.
- Live D1 schema read-only inspection confirmed agentsam_api_credentials (22 columns), agentsam_agent_run_event (16 columns), agentsam_account_policy (20 columns), user_secrets (19 columns), existing usage and spend tables. No schema mutations. Existing settled usage tables have no authenticating credential attribution column; account policy includes per-call and per-session caps, not per-credential monthly limits. No reusable environment definition store was identified.

## Blocking gaps (do not claim complete)

- Hosted ASRust production write policy still allows only exact canary target. Need account-owned custody profile provisioning/rotation policy and explicit verified migration before normal credentials can be ASRust-managed.
- No production credential changed, no protected provider replacement that verifies then activates atomically across all runtime selection paths; old credential is retained. Explicit native sync is conservative and cannot overwrite conflicting credentials. The raw native CLI compatibility lane still receives an authorized provider key for a direct provider call; proof of workload-scoped release is not complete.
- No canonical reusable environment-definition persistence, network egress restriction enforcement, workload identity/grants and verified runtime bootstrap contract. The existing settings view inventories real runtime targets and sessions rather than pretending to create or launch persisted environments. These need an approved contract/storage/enforcement design.
- Credential-level monthly hard limits, settled credential-specific billing and resource-wide enforcement not available; partial ACP client-reported metrics are labeled. No independent ledger was added.
- Full Local Studio TypeScript gate: 142 residual diagnostics after dependency recovery (136 in unchanged baseline files, six in pre-existing host methods); no separate clean baseline typecheck performed. No live authenticated web/desktop/mobile acceptance or production deployment in this wave.
- Existing sibling PR #1542 covers Touch ID/passkey saved-key step-up and desktop packaging. Preserve its behavior and validate integrated changes before release.

No real credential plaintext was intentionally read, no production database row or external workload was changed, and no deployment from a branch is authorized.
