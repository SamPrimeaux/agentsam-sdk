# AgentSam identity and connections UI
A dependency-free HTML/CSS/JS design package for the coding agent. Includes the original provided WebP backgrounds, actual AgentSam SVG, mobile/desktop responsive views, installable preview PWA shell, and transactional email templates.

**This is a UI prototype, not a production authentication system.** All records and statuses in the example are fictional. Do not enter real passwords. The six-digit demo code is 123456; the eight-digit demo PIN is 12345678. The QR encodes an example.invalid URL and cannot pair a real computer. Native and OAuth actions explicitly open an integration notice. No credentials are transmitted, stored or logged by this preview.

## Preview
Extract the whole folder. From that folder:
    python3 -m http.server 8080 --bind 127.0.0.1
Open http://127.0.0.1:8080/ in a browser. Use Explore screens to see each auth, recovery, pairing and account view. The index can also open directly from disk for ordinary visual review, but PWA features require localhost or HTTPS.

The PWA manifest and service worker are scoped to this preview directory, with app icons and offline static asset caching. Installation depends on the browser/device. On an iPhone, host on HTTPS, open in Safari, use Share → Add to Home Screen. A phone is a controller, not an execution host. Real connection requires the SDK integration. Do not deploy the mock as production authentication.

## Structure
- index.html — accessible portal shell, preview navigation, install controls.
- auth-theme.css — shared theme, original metallic images, responsive layouts.
- portal.js — 23 preview screens, simulated transitions, code entry, resend timer and settings.
- assets/ — both original WebP files, verified official SVG, generated PNG icons, placeholder QR.
- manifest.webmanifest and sw.js — standalone PWA shell and static-only offline cache.
- emails/ — transactional 6-digit and 8-digit HTML + plain-text templates.
- INTEGRATION.md — concrete handoff and production acceptance criteria.
- tests/ — smoke tests for routes and asset references.

## Brand provenance
Official white logo retrieved from SamPrimeaux/agentsam-sdk, path apps/local-studio/frontend/public/brand/agentsam-mark-on-dark.svg, blob SHA 50e61170c10c84a35ad18aa72936c903e53a9c6f. Backgrounds are the two user-provided WebP files, landscape 2048×1365 and compact 800×800. Verify redistribution rights before publishing the backgrounds publicly.

## V2 desktop connection expansion
Open connections.html directly, or use Desktop connections in the portal header. The settings screen adds inbound controllers, outbound computers, QR/computer-code dialogs, SSH profiles, revoke and availability preferences. All UI record changes are local demonstration state only. The sample QR is not a live challenge.

Read CONNECTIONS-INTEGRATION.md for the proposed end-to-end connection-grant protocol and SDK integration criteria. The pairing-reference/ directory contains independent, tested random-generation and HMAC primitives; never import server secrets into UI. This is not an implemented Worker or an actual QR/PIN service.

Run:
    node tests/smoke.cjs
    node tests/connections-smoke.cjs
    node --test pairing-reference/challenges.test.mjs
