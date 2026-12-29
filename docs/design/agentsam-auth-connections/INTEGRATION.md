# Coding-agent handoff: complete the platform, not a parallel demo

Use the supplied interface as a design and interaction reference. Port it into the existing auth portal, web settings and native shell; do not replace the existing identity implementation wholesale. This bundle contains no production auth, real QR challenge or native bridge. Remove all demo records, fixed codes, simulated transitions and the preview selector from production. Fail closed if a backend method is absent.

## Existing locations to inspect
- packages/identity/src/frontend/auth-portal/ (pages, shared theme, company-branding.js, desktop-identity-bridge.js)
- packages/identity/src/core/sessions.js and recovery/d1-password-reset.js
- apps/local-studio/frontend/src/components/desktop/DesktopIdentityPortal.tsx
- apps/local-studio/frontend/src/lib/desktop/native-auth.ts
- apps/local-studio/backend/worker/{device-enrollment.js,device-credential-mint.js,passkeys.js,notify-host.js,account-policy.js,studio-hook-runtime.js,webhook-operations.js}
- apps/local-studio/scripts/{copy-auth-portal.mjs,stage-shell-assets.mjs,verify-brand-assets.mjs}
- apps/local-studio/agentsam.app.json; packages/agentsam-desktop-shell/manifests/local-studio.json and src-tauri/
- packages/agentsam-communications, packages/agentsam-hooks, protocol/notifications/README.md
- Existing Worker/PWA manifest, service worker and routes: find and reconcile; do not register overlapping service workers or change existing installed PWA identity without a migration.

These paths came from the earlier SDK audit; verify against the current checkout before modifying. The distributed UI does not modify that repo.

## Shared view contract
Map these conceptual actions onto existing authenticated server/native methods rather than inventing APIs:
| UI | Service requirement |
|---|---|
| Sign in / signup | Existing identity service; generic errors, verification and session issuance |
| Email OTP | Server issues purpose-bound challenge; returns opaque flow ID, masked destination, expiration, resend availability; verification is atomic |
| Passkey | Server-generated WebAuthn challenge with correct RP/origin and user verification; native bridge when appropriate |
| Recovery | Existing password-reset service; reset authorization is bound to recovery flow, not login |
| Backup code | Single-use atomic redemption with account and policy binding |
| Desktop onboarding | Invoke existing installed app/native runtime, discover local install identity, enroll device key, verify proof of possession and actual reachable runtime |
| PIN request | Existing signed-in account resolves eligible computer and verified account address; creates one-time 8-digit challenge for target/initiating client |
| QR share | Desktop generates short-lived opaque verification URL for explicit connection request; use actual QR encoder, never permanent tokens |
| Phone scan | OS camera opens trusted HTTPS verification page; optional in-app scan with consent and a manual PIN fallback |
| Confirmation | Display server-sourced target, requesting client, scopes and policy; step-up when required; redeem once |
| Connection list | Read actual account-scoped grants, verified heartbeat and reachability, distinguishing phone/browser controller from desktop execution host |
| Remove access | Revoke connection grant server-side and invalidate dependent credentials; no local-only removal |
| Notifications | Verify account/contact, separate notification from login address, use real platform transactional delivery; preferences persisted server-side |

Suggested frontend adapter operations (names conceptual): signIn, createAccount, beginChallenge, verifyChallenge, resendChallenge, beginPasskey, finishPasskey, resetPassword, redeemBackupCode, beginConnection, getConnectionStatus, confirmConnection, revokeConnection, listConnections, initializeRuntime, verifyRuntime, getPreferences, updatePreferences. Reconcile with actual SDK client contracts. Use existing auth_flow_id and canonical account_id wherever applicable; never let browser-provided account IDs authorize access.

## Security requirements
- No fixed demo codes or mock successful states. Use secure random codes, purpose/binding-aware keyed hashes at rest, strict attempt and resend limits, server-authoritative expiration, single-use atomic redemption and rate limits across account/IP/flow.
- Email OTP is not phishing-resistant MFA, and alone is not sufficient for high assurance remote execution. Require authenticated account, target and initiating client binding and permitted step-up; enforce device proof of possession and least-privilege grants.
- Never put code, session token, private key, or bearer credential into QR payload, URLs, outbox logs, analytics, console or service-worker caches. A QR may carry an opaque reference that only opens a verified pending request.
- Do not trust arbitrary message replies as authorizations. Validate provider signatures and route normalized, deduplicated events to the existing approval queue.
- Do not request mailbox access to autofill a code. Use autocomplete=one-time-code and mobile numeric inputs.
- Use actual server state for code expiry, resend, error, loading, delivery and pairing status. Current demo cooldown and expiry are illustrative, not security controls.
- For live password screens use correct browser autocomplete tokens and existing secure validation; do not retain raw passwords in UI state.
- Escape template variables. Send HTML plus plain text with the platform's verified Resend sending domain and proper headers; never require users to connect their own Resend accounts. Keep OTPs out of ordinary message history. Templates require production branding and validated delivery integration.
- Session storage must follow existing SDK security model (secure HttpOnly web cookies, native secure storage, appropriate CSRF and session revocation). No access token in localStorage.

## Build and PWA packaging
Copy the approved assets into the shared identity asset tree and ensure web Worker static build and Tauri bundle both stage them. Preserve existing AgentSam app identifier and PWA scope/id; choose the canonical configured origin (do not hardcode a user's machine). Use relative static routes and a shared CSS file.

The included service worker is intentionally scoped to a standalone preview and caches only immutable public shell assets. For production, merge into the existing PWA strategy; keep all API calls, identity/session responses, OAuth redirects, QR verification requests and personalized documents network-only. Never cache credentials or protected pages. Verify update behavior, asset versioning and home-screen branding. Native app packaging uses the same brand files but does not require a browser PWA service worker.

PWA install: Android/Chromium installation when eligible; iOS Safari Add to Home Screen instructions (no fake install prompt). Mobile camera permission is optional; System Camera + HTTPS URL and manual PIN remain available. Push is distinct from connection authorization; request permission only with user intent, register actual subscription, report delivery status.

## Database and transport
Use accounts.id as canonical principal after resolving legacy records. Inspect accounts, auth_sessions, account_passkeys, agentsam_device_keys, plugin installations, terminal_instances, connection-grant and pending-challenge tables before creating new schema. Migrate tenant_id, supabase_user_id, person_uuid carefully; preserve compatible records and existing credentials. Do not assume IAM MCP iam_mcp_inneranimalmedia client is the AgentSam client. AgentSam must work with that plugin disabled.

Existing messaging, hooks, approvals, outbox, webhook events/deliveries should be integrated, not duplicated. Use provider receipts and canonical event routing, actual connection state and policy-driven action approvals. Keep test email/diagnostics in operator settings, not consumer onboarding.

## Acceptance checklist
1. Fresh macOS install, no checkout or user-specific paths, sign in via shared identity, start/verify bundled runtime.
2. Web, desktop, and phone sign-in and recovery using real authorized methods; error, resend, expiry and repeated-code tests.
3. Authenticated phone scans desktop QR; manual 8-digit email PIN is an alternative. Account owner sees target and explicit grant. Wrong target/client/account, revoked and replayed challenges fail. No command-line requirement.
4. Phone can perform a permitted operation on the desktop; ordinary buttons reflect server receipts. Revocation actually blocks access; reboot/update preserves valid grants.
5. Real transactional email received, validated template variables and delivery receipts. No plaintext codes retained in outbox/history.
6. PWA served over HTTPS, installed on iOS/Android or equivalent supported tests, icons and offline shell work; no private response cached. Native app assets verified separately.
7. Existing working passkeys and connections preserved, isolation verified, no mock state shipped. IAM MCP disconnected functional test.
8. Build/verify existing project scripts, test actual signed packaged desktop launch where credentials are available and Worker staging. Report precisely what is verified vs blocked. Coordinate production migrations/releases via the project's release process.
