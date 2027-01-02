# Apple Developer enrollment + iOS sprint — 2027-01-01

Status: PREPARED, not enrolled, nothing paid. Sam's call (Jan 1): enroll as
**individual Sam Primeaux**, pay the $99/yr fee, start the iOS sprint.
PR #1545 (`fix/agentsam-apple-phase`) merged Dec 30, branch deleted; this
audit is against current `main` (`d7e73b2`, Jan 1).

## Audit — what exists today

- **Desktop shell is real, iOS target is not.** `packages/agentsam-desktop-shell`
  is Tauri 2 (`@tauri-apps/cli ^2`), version 2.6.26, macOS AgentSam.app + DMG
  scripts. There is **no `src-tauri/gen/apple`**, no Xcode project, no iOS
  build script in `package.json`. Mobile exists only as manifest intent:
  `platform_profiles.mobile` targets ios/android, "must not depend on
  executable sidecars", icon profile for iOS (1024, system mask) already defined.
- **Bundle ID settled:** `com.inneranimalmedia.agentsam` (manifest
  `local-studio.json`, owner-approved in `apps/local-studio/AGENTS.md`).
  Former `com.inneranimalmedia.local-studio` survives only in 2 migration/
  compatibility files. Deep-link scheme `agentsamstudio`. Register exactly
  this one App ID first; do not mint variants.
- **Swift is macOS-only today:** `swift-island` (companion/menu), `swift-rc-helper`
  (SMAppService, Keychain), `swift-proto`. 23 Swift files, all desktop.
  `UNUserNotificationCenter` used for local macOS notifications.
- **APNs: not built.** Zero `aps-environment` entitlement, zero
  `registerForRemoteNotifications`, zero APNs code in repo search. Push is a
  sprint build item, not a switch to flip. (Dec 26 APNs approval flow was
  directed; registration/delivery unverified — consistent with no code found.)
- **Entitlements (macOS):** `src-tauri/entitlements.plist` = allow-jit +
  automation.apple-events only. `Info.plist` carries Apple Events usage
  string (iMessage send) + continuity contract. No sandbox entitlement —
  correct for Developer ID distribution, would need work for Mac App Store.
- **Signing/notarization: prep only.** `docs/release/SIGNING_NOTARIZATION_PREP_2026-12-20.md`
  is stale (claims no src-tauri; shell now exists) but its checklist stands:
  Developer ID Application cert, hardened runtime, `notarytool`, staple,
  `spctl` verify. Current builds are ad-hoc/locally signed, not notarized.
  `bundle:app` still needs updater key custody resolved
  (`createUpdaterArtifacts:false` workaround in `bundle:app:local`).
- **Privacy/terms pages exist** in repo (`apps/frontend/public/site/privacy/`,
  `terms/`, mirrored in local-studio). **No support page found** — App Store
  Connect requires a support URL. Verify privacy URL is live on
  inneranimalmedia.com before submitting anything; repo presence ≠ live.
- **Xcode constraint (hard):** Sam's iMac (M4, 16GB, macOS 27.2.1) has
  Command Line Tools only, no full Xcode, ~27GB free (Dec 23). iOS builds,
  simulator, signing UI, and TestFlight upload all require full Xcode
  (large download, tens of GB with iOS runtime). Disk space is a real
  blocker to clear first — Expansion drive can hold archives/weights, but
  Xcode + simulator runtimes want internal APFS space.

## Enrollment checklist — individual (chosen path)

1. Apple Account with 2FA on, legal name Sam Primeaux — seller name on the
   App Store will be his personal legal name. That is the tradeoff of
   individual enrollment; accepted Jan 1.
2. Enroll at developer.apple.com/programs/enroll or Apple Developer app,
   **Individual**, pay $99/yr with his own card. No D-U-N-S needed.
3. After activation: note **Team ID** (10-char) — everything keys off it.
4. Certificates, Identifiers & Profiles:
   - App ID `com.inneranimalmedia.agentsam` (explicit), capabilities:
     Push Notifications (when APNs slice starts), Associated Domains
     (universal links), Sign in with Apple only if/when adopted.
   - Apple Development cert (Xcode-managed is fine to start).
   - Apple Distribution cert (TestFlight/App Store).
   - Developer ID Application cert (macOS DMG outside App Store).
   - APNs Auth Key (.p8) — one key, vault custody, never in repo.
   - App Store Connect API key (.p8 + Issuer/Key ID) for CI/TestFlight upload.
5. App Store Connect: create app record (bundle ID above, name AgentSam —
   check name availability), privacy policy URL, support URL (to build),
   age rating, privacy nutrition labels, export compliance (standard HTTPS
   encryption declaration).

## Organization path (deferred, for the record)

Inner Animal LLC enrollment would list the LLC as seller and allow team
roles, but requires: legal entity in good standing, D-U-N-S number for the
LLC (free, up to ~5 business days from D&B + ~2 for Apple to receive),
binding-authority verification. Individual → organization conversion is
possible later via Apple Developer Support. Do not block the sprint on it.

## iOS sprint sequence

0. **Clear disk + install full Xcode** on iMac; sign in with enrolled
   Apple Account; download iOS simulator runtime. Verify `xcodebuild -version`.
1. **Tauri iOS init:** `tauri ios init` in desktop-shell (generates
   `gen/apple`), set development team, bundle ID from manifest, iOS icon
   from existing profile. Mobile adapter per manifest: no sidecars, no
   bundled Node, hosted authority `agentsam.inneranimalmedia.com`.
2. **First device build** on Sam's iPhone 13 Pro (1170×2532): login →
   chat → one real run. Signing: Xcode-managed development profile.
3. **TestFlight internal:** distribution cert + profile, archive, upload,
   internal testers. External testing needs beta review + privacy/support URLs live.
4. **APNs slice:** entitlement, registration, token → account/device table
   (existing spine, agreement before schema), server send via .p8 key,
   approval-notification use case first.
5. **Universal links:** Associated Domains + `apple-app-site-association`
   on inneranimalmedia.com; keep `agentsamstudio://` as fallback.
6. **Desktop notarization in parallel:** Developer ID sign AgentSam.app +
   sidecars (each helper own signing suffix per manifest), hardened
   runtime entitlements review (justify allow-jit), notarytool + staple,
   Gatekeeper verify on a clean account. TCC grants stop resetting once
   identity is stable.
7. **App Store submission** only after TestFlight proof: screenshots
   (6.5"/6.9" iPhone), description, privacy labels, review notes with
   demo account (no 2FA), IAP decision — subscriptions sold in-app would
   require StoreKit/IAP or an approved external-purchase path; Stripe
   checkout inside the iOS app is an App Review risk to decide explicitly.

## Exact blockers

1. Enrollment/payment not done (Sam's hand, by design).
2. No full Xcode + ~27GB free disk on iMac.
3. No iOS target in repo (`gen/apple` absent) — sprint item 1.
4. APNs entirely unbuilt.
5. Support URL page missing; privacy URL live-status unverified.
6. Updater signing key custody unresolved (`bundle:app` false-red).
7. App name "AgentSam" availability in App Store Connect unchecked.
8. IAP vs Stripe-in-app decision owed before App Store submission.

## Update — code readiness slice (PR #1600)

Sam authorized code readiness Jan 1. Built: iOS bundle config generation
(Team ID from env only), ios:check/init/dev/build scripts, APNs entitlement
+ Swift + truthful `apns_status` scaffold, support page, signing env
placeholders, tests. Still blocked: enrollment/payment (no Team ID yet),
full Xcode + disk on iMac (no `gen/apple` until `tauri ios init` runs
there), APNs backend schema/key, App Store Connect record. Detail:
`docs/apple/ios-readiness.md`.
