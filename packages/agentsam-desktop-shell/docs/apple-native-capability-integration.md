# Apple native capability integration

The existing Apple consolidation, environment, RC and Vault lanes remain the owners of their work. This additive slice adds read-only, process-scoped diagnostics to the RC helper and its existing desktop settings panel; it does not enable computer use, approve requests, provision VMs, run inference, or install a widget.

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

