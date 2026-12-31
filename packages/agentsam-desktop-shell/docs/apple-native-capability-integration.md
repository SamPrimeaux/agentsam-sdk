# Apple native capability integration

The existing Apple consolidation, environment, RC and Vault lanes remain the owners of their work. This additive slice adds read-only, process-scoped diagnostics to the RC helper and its existing desktop settings panel; it does not enable computer use, approve requests, provision VMs, run inference, or install a widget.

## One desktop product (owner correction, 2026-12-29)

The installable macOS product is `AgentSam.app` (`com.inneranimalmedia.agentsam`), built by this package's Local Studio manifest and Tauri release pipeline. Swift is an implementation language, not a second product identity: extend the existing Swift island, RC helper, Rust native commands and React product surfaces. A separate iOS app, if commissioned, belongs to the mobile application owner and uses existing shared contracts; it is not the desktop deliverable.

The unmerged `AgentSamNative.app` / `native-preview` experiment at commits `7279145f0` and `8a472ec46` is superseded as a product target. Its history is retained for selective recovery; no independent application, session store, duplicate OAuth broker, or widget bundle is shipped. The application gate rejects independent macOS Xcode application targets in this desktop shell. The actual desktop account portal consumes the existing Identity public-config readiness, distinguishes the dedicated Google Desktop credential from browser OAuth, and offers the existing Inner Animal Media handoff. No new authorization authority or hard-coded installation URL.

| Prior preview work | Canonical destination and gate |
| --- | --- |
| Identity / provider OAuth and Connections | Existing desktop account portal and authenticated Connections/Plugins surfaces; use canonical service origin, PKCE and secure store; verify actual login and grant flow. |
| Local approval / biometric presence | Existing RC helper and approval challenge protocol; no parallel enrollment, local approval gate, or key rotation. |
| Screen capture / Accessibility | Existing foreground desktop UI + scoped, reviewed platform commands; verify permissions in the executing process. |
| Core ML / Metal | Existing provider adapter and native helper; verify real inference and capability receipts before enabling. |
| Virtualization / power | Existing registered machine/container providers and leased RC power assertions; no unmanaged VM factory. |
| WidgetKit | Extension embedded and signed within the canonical app bundle, only after app-group provision and signed-device acceptance. |

## Trust boundaries and delivery

- Device key custody: existing RC helper, ES256 proof of possession, Secure Enclave or explicitly non-extractable Keychain fallback. Creation must never overwrite an existing key. Existing Keychain keys are not rotated by this change; hardware availability and enrolled custody are separate facts. No cloud KMS substitute for the local device signing key.
- User presence: interactive macOS/iOS application must use LocalAuthentication, with a separate presence-gated approval key. Bind signatures to the existing approval id, exact action digest, account, device, nonce and expiry; server consumes atomically once. Background enrollment key is not evidence of user presence. Never approve based on a client boolean.
- ASRust KMS: Local Studio Worker already owns the Vault integration. Keep legacy VAULT_MASTER_KEY reads until verified migration; use existing ASRust binding, account-scoped credentials, purpose-separated versioned ciphertext envelopes and fail-closed reads. Do not create a new table or grant permissions before a caller exists. Never overwrite ASRUST_KMS_ROOTS. Production HYOK/HSM not verified.
- Screen context: build interactive ScreenCaptureKit picker and explicit session-scoped capture in the actual UI process. Nonprompt preflight is not capture or permission for a different process. No background recording, upload, or retention by default.
- Accessibility: use only the explicitly authorized UI session; restrict operation schemas, target and scope, recheck before each operation, visible stop and revocation. No unrestricted remote Apple event or AX bridge.
- Core ML / Metal: discover compute devices, then register a real model provider only after successful model loading and inference. Do not equate hardware with model support or performance. Existing provider contract owns selection.
- Virtualization: existing machine registry/provider discovery owns VM and Apple Container lifecycle. Hardware probe alone does not imply entitlement, guest compatibility, installed tool or successful boot. No automatic install, boot or use of user's existing containers. Scoped environment selection and receipt.
- IOKit: existing RC helper owns process-scoped power assertions; use a supervised persistent IPC session and release on terminal task, cancellation or disconnect, with a finite lease (implemented in the helper: optional ttlSeconds, 1–3600 seconds, default 900; OS releases at timeout). Do not launch one helper per hold or permanently caffeinate the host.
- WidgetKit: native extension in signed Apple application target, app-group snapshot containing minimal account-bound status with expiry and sign-out invalidation; never expose tokens or task payload. Quick actions route to the existing command registry/policy, not direct execution.

## Required next gates

Native packaged test on clean Mac: verify helper identity, absence of surprise prompts, real app-process TCC permission boundaries and revocation; then per-feature functional proof. iOS simulator plus device tests for biometric and widget paths. The existing .agentsam distribution-desktop desktop-verify operation now runs the native capability and expiring power smoke test against the final bundled helper and saves its receipt; the remaining per-feature gates belong in the same runner. Test Intel and supported older macOS fallbacks. Do not enable production KMS grants or migrate existing ciphertext as part of this Apple diagnostic slice.

## Bundle identity cutover — acceptance required before release

The owner-approved Apple identity is `com.inneranimalmedia.agentsam`.
Keep `local-studio` as the immutable portable app ID and `agentsamstudio`
as the compatible deep-link scheme. The CLI prefers the new bundle, but
can launch the old bundle and creates handoffs in the selected bundle's
data directory. The candidate's signed native executable identifiers are
declared in the existing manifest; the bundle verifier checks them and
the shared signing team. Node remains a truthful bundled dependency.

**Not an installed migration:** do not publish/install the renamed bundle
over an existing installation until the application-data directory,
WebKit storage/preferences, local identity database, workspace/CAD state,
Keychain access, device key and updater path have been verified with
backup/rollback and old app processes stopped. Do not silently recreate
credentials or overwrite an existing destination. Existing launchd job
labels remain stable during this preparation. In a separate authorized
cutover, adopt bundle-managed service registration for the existing
agentsamd and iMessage pump, with exactly one running service per role.
Preserve independent headless CLI installations and their user-approved
service lifecycle. No TCC reset, blanket permission grant or service
registration is performed by packaging.

A real development-signed copy can validate the bundle seal and signing
identity, but it does not prove macOS Background Items display text,
first-run consent, entitlement continuity, or notarized distribution.

### Explicit macOS bundle-identity cutover

Before replacing the installed AgentSam.app, inspect the metadata-only cutover
gate:

```sh
agentsam open --migration-status --json
```

Keep the old signed application backed up. Quit both desktop versions and all
app-owned writers of the desktop data root (CAD, Identity, dedicated Chrome
profile, and relevant bundled helpers); do not terminate independent authorized
headless runtime sessions. The preparation refuses active desktop processes,
open native-data handles, unsafe paths, and conflicting native destinations.
It never stops processes or copies credentials.

With the candidate **already built and signed**, explicitly choose continuity:

```sh
agentsam open --prepare-identity-migration --app /path/to/AgentSam.app --acknowledge-os-reauthentication --json
```

The command checks the first-party Apple team, new bundle identifier and signed
`AgentSamDesktopContinuityContract` Info.plist value, then writes only a private,
no-overwrite receipt containing fixed bundle IDs and the legacy root's device
and inode. No app is installed, launched, or replaced. The renamed app checks
this receipt before initializing Tauri or WebKit (including Finder/updater
relaunch). The normal CLI launcher also verifies the selected bundle when a
receipt exists. Fresh installs without legacy state need no receipt.

| Store | Cutover behavior |
| --- | --- |
| Native LocalContent library and grants | Use the same original app-owned root and preserve absolute references. Existing owner validation remains active. |
| CAD projects and artifacts | Use the same original native root; no copied checkpoints or overwritten projects. |
| Identity SQLite and WAL/SHM | Keep the existing database path and Identity owner; require quiescence, never copy a live database or recreate credentials. |
| Dedicated Chrome profile | Keep the existing app-owned profile path; never read/copy cookie or credential databases during preparation. |
| Workspace handoffs | Remain ephemeral and scoped to the selected bundle ID, never reused across identities. |
| WebKit, macOS preferences and Keychain | Preserve old stores in place. WebKit/preferences are OS-owned and may require supported sign-in/settings import. Existing Keychain service remains unchanged; verify access with consent. |
| Cache | Separate per-bundle disposable cache; both native-state roots remain protected from cache deletion. |

After preparation, verify the new signed app, manually replace only after
backup and explicit approval, and test local Identity, account sign-in,
projects, file grants, browser and CAD continuity. macOS may require new
permissions for the renamed application; do not reset TCC. Existing data is
not migrated into a second database. The legacy root is intentionally retained
as durable application storage for this customer, while fresh installs use
the new bundle's own directory.

Rollback while quiescent:

```sh
agentsam open --rollback-identity-migration --json
```

This removes only the prepared receipt. It does not restore binaries, reverse
edits, downgrade database schemas, or remove either OS-managed state tree.
Reinstall the backed-up old app only after confirming compatibility with data
written by the new version. If an independent new native root has acquired
durable state, rollback refuses and owner-specific review is required.

The already-installed legacy updater cannot enforce the new guard **before**
replacing its app. Do not distribute the renamed bundle as an automatic legacy
update until the manual cutover/backup/rollback and real signed permission and
session acceptance have been demonstrated. The new startup guard protects native
data from silently initializing a competing root, but cannot guarantee rollback
of an earlier executable. Do not launch the old and new bundle concurrently.
Development signing is not Developer ID distribution or notarization proof.
