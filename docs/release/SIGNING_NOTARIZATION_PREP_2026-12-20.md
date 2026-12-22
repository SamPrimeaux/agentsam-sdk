# Signing / notarization prep — Lane 8 (2026-12-20)

Status: PREP ONLY. No signature has been applied, no artifact has been
submitted to Apple, Microsoft, or any app store, and no submission is claimed.
Current distributables from this checkout are npm tarballs and Vite web
dist; no native binary (`.app`, `.dmg`, `.exe`, `.msi`) is produced here, so
there is currently nothing to codesign or notarize. A repo-wide search finds
no `src-tauri/`, `tauri.conf.*`, `electron-builder`, or platform packager
config in this checkout.

## Prep checklist (executes under DIST-07, credentials via vault only)

1. Apple: `Developer ID Application` certificate in vault; `codesign
   --deep --force --options runtime --sign "<identity>" <bundle>` with a
   hardened-runtime entitlements plist (no `com.apple.security.cs.allow-jit`
   unless the runtime justifies it).
2. Apple: `xcrun notarytool submit <dmg|zip> --wait`, then
   `xcrun stapler staple <artifact>`; verify with
   `spctl -a -vvv -t install <artifact>`.
3. Windows: EV code-signing certificate in vault; `signtool sign /fd SHA256
   /tr http://timestamp.digicert.com /td SHA256 <exe|msi>`; verify with
   `signtool verify /pa /v`.
4. Provenance per distributable (npm, Node SEA, Go daemon, future desktop
   wrapper): artifact SHA256, SBOM, platform/arch matrix, install receipt,
   `agentsam doctor` — see DIST-06/DIST-07 in
   `docs/roadmaps/ROAD_TO_REAL_DISTRIBUTION.md`.
5. Never commit certificates, provisioning profiles, or API keys; signing
   credentials live in Vault with deployment-configured storage only.

## Non-goals tonight

No Mac App Store / Microsoft Store submission, no TestFlight, no `noStore`
workaround claims. When a wrapper lands, this file grows a dated run log
with the exact commands, artifact SHAs, and notarization UUIDs.
