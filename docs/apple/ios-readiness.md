# iOS readiness — built vs blocked (2027-01-01, PR #1600)

## Built in this PR (code, not claims)

- **iOS bundle config generation**: `build-brand.mjs --target ios` emits
  `bundle.iOS` (minimum iOS 15.0) with `developmentTeam` read from
  `APPLE_DEVELOPMENT_TEAM` env only — no hardcoded Team ID, no placeholder.
  Deep-link scheme `agentsamstudio` now declared for mobile too.
  Bundle ID stays the settled `com.inneranimalmedia.agentsam`.
- **Scripts** (`packages/agentsam-desktop-shell`): `ios:check` (truthful
  probe), `ios:init` (`tauri ios init`), `ios:dev`, `ios:build`
  (fails without a valid Team ID). No GitHub workflow added — standing
  rule: no workflow restructuring without Sam's explicit go.
- **APNs scaffold**: `Entitlements.ios.plist` (development) +
  `Entitlements.ios.production.plist` (TestFlight/App Store),
  `src-tauri/ios/AgentSamPush.swift` (permission + registration, token
  hex helper), Rust `apns_status` command reporting `not_registered` /
  backend `unbuilt`. **Push does not work yet** — see blockers.
- **Support URL page**: `apps/frontend/public/site/support/index.html`
  (canonical https://agentsam.inneranimalmedia.com/support) linking the
  existing privacy/terms pages. Repo presence ≠ live; verify after deploy.
- **Signing placeholders**: `scripts/apple-signing.env.example` names every
  env var (Team ID, Developer ID identity, notary API key, APNs key).
  No secrets in git; .p8 keys belong in the vault.
- **Tests**: `scripts/ios-readiness.test.mjs` wired into package `test`.

## Blocked — exact gates

1. **Apple Developer enrollment/payment** (Sam's hand): identity, legal
   agreement, $99. Until activation there is no Team ID, so no device
   signing, TestFlight, APNs capability, or notarization.
2. **Xcode**: iMac has Command Line Tools only (~27GB free Dec 23).
   `tauri ios init` generates `gen/apple` only on a Mac with full Xcode +
   iOS runtime; disk must be cleared first. The generated Xcode project is
   therefore NOT in this PR — committing a hand-faked one would be a lie.
3. **Desktop-heavy Rust shell**: tray/menu/sidecar modules are desktop
   code; first `ios:dev` compile will surface cfg-gating work. Not proven
   until it compiles on the iMac.
4. **APNs backend**: no device-token table/endpoint agreed (schema needs
   Sam's agreement), no APNs .p8 key until enrollment. Swift file must be
   added to the generated Xcode target manually once.
5. **App Store Connect**: app record, name availability, privacy labels,
   IAP-vs-Stripe decision — after enrollment.

## First commands on the iMac (after enrollment + Xcode)

```bash
cd ~/agentsam-sdk/packages/agentsam-desktop-shell
export APPLE_DEVELOPMENT_TEAM=<10-char Team ID from developer.apple.com>
npm run ios:check
npm run ios:init
npm run ios:dev
```
