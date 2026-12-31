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

### Read-only cutover gate

Before replacing the installed AgentSam.app, run `agentsam open --migration-status --json`.
This local-only check returns nonzero when legacy durable state is present,
both bundle identities contain data, or path metadata cannot be inspected safely.
It never reads file contents, follows symlinked state paths, copies data, opens
Keychain, or launches the application. The normal CLI launch refuses the renamed
bundle while this gate is blocked; the verified legacy bundle remains launchable.
This is **not** a migration implementation, and it does not intercept Finder,
the legacy installed updater, or other installation pathways. Release operators
must run the gate before any replacement; do not publish the renamed update while
an installed-user migration remains unimplemented.

Known native state owners and migration boundaries:

| Path relative to the bundle's Application Support root | Owner and action |
| --- | --- |
| `.agentsam/content-library` | Native LocalContentHost; explicit user-content migration may be eligible after verifying a complete manifest, quiescence and no destination conflicts. |
| `.agentsam/content-grants.json` | Native LocalContentHost authorization; revalidate user-granted directories and permissions; never blindly copy grants. |
| `cad/projects`, `cad/artifacts` | Native CAD; quiesce/checkpoint engine sessions, verify complete artifacts, and never overwrite an existing project. |
| `identity.sqlite`, WAL/SHM | AgentSam Identity; use identity-owned SQLite backup/import and verify signed session continuity; no raw live database copy. |
| `browser/chrome-profile` | Dedicated Chrome profile; treat as sensitive OS/browser-managed state; supported import or reauthentication only, no raw profile/cookie copy. |
| `handoffs` | One-time workspace launch capabilities, not durable state. Use the selected bundle identity for fresh handoffs; never migrate these files. |

WebKit website data and macOS preferences are independent bundle-ID-scoped
stores. Preserve them in place, inspect only their existence in the preflight,
and validate supported application-level export, settings import or
reauthentication rather than copying credential/cookie stores or raw plist
files. The stable native Keychain service is retained as internal compatibility
in `commands/keychain.rs`; confirm access under the candidate's signed identity
with the system's consent UI. Do not reset or duplicate the vault. Unclassified
Application Support entries require owner review before migration.

A future authorized cutover must stop both desktop versions and their app-owned
helpers, stop CAD/identity/dedicated profile writers, checkpoint databases
through their owning services, and drain in-flight handoffs. Preserve independent,
user-approved headless runtime sessions. Prove backup and rollback, copy only
eligible app-owned durable state with no-overwrite semantics, verify actual
session/workspace/CAD continuity, and then retire the old install. Metadata
readiness is not signing proof, authorization, process quiescence, or a successful
migration receipt.
