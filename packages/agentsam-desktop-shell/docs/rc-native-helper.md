# AgentSam RC native helper

The always-on device-side owner for AgentSam Remote Control on macOS:
enrolled device signing key, SMAppService background-service lifecycle,
and scoped power assertions. Built-in service inside `AgentSam.app`
("AgentSam Remote Control" in Login Items), not a separate app — one
signing identity, one Keychain/TCC grant set, one device identity.

Separate from the Swift island by contract: the island is
presentation-only and holds no auth; this helper is the one native owner
daemons (Go/Rust/Python/JS) request signatures from, so no daemon
reimplements Secure Enclave or Keychain access.

## Ownership

| Concern | Owner |
|---|---|
| Device private key | Helper: Secure Enclave P-256, else non-exportable Keychain key, else explicit `unavailable`. Never plaintext file, never silent downgrade. |
| Proof of possession | Helper signs caller bytes (ES256). Enrollment authority is decided by the daemon/server chain, not the helper. |
| Background service | Helper via `SMAppService.agent(plistName:)`; plist in `Contents/Library/LaunchAgents/`, binary in `Contents/MacOS/`. |
| Power assertion | Helper, scoped per hold id, released explicitly or on exit. Native scoped equivalent of `caffeinate`. |
| Wire contract | `swift-rc-helper/Sources/AgentSamRCHelperCore/Protocol.swift` and `src-tauri/src/rc_helper.rs`, kept identical by `scripts/rc-helper-contract.test.mjs`. |

## IPC

JSON-lines on stdin/stdout, `v: 1`, correlated by `id`. Allowlisted
commands only: `key.ensure`, `key.sign`, `key.status`,
`service.register`, `service.status`, `service.unregister`,
`power.hold`, `power.release`, `platform.status`. Unknown commands are rejected.
Power holds expire natively: optional `ttlSeconds` (1–3600, default 900); repeating an active hold id does not extend its deadline. `platform.status` reports read-only process-scoped hardware and permission diagnostics, never an authorization for another process.

`key.status` / `key.ensure` report `storageClass`
(`secure_enclave` | `keychain` | `unavailable`), `keyAlg` (`ES256`),
RFC 7638 `thumbprint`, and `publicKeyJWK` (public members only).
`service.*` report `serviceStatus` (`not_registered` | `enabled` |
`requires_approval` | `not_found` | `unavailable`), `signingIdentity`
(`developer_id` | `ad_hoc` | `unsigned` | `unknown`), and
`bundleIdentifier`. `requires_approval` means the user must allow the
background item in System Settings > General > Login Items — a
successful registration awaiting a human, not an error, not a running
service.

## Signing truth

Current desktop signing is ad-hoc (`signingIdentity: "-"`, entitlements
only `allow-jit`). Consequences, reported not hidden:

- No team identity, so Keychain ACLs, TCC grants, and Background Task
  Management attribution churn on every rebuild; Login Items approval
  may need re-granting.
- Secure Enclave keys with persistent shareable ACLs and data-protection
  Keychain access groups need a Team ID. The code is built to the
  optimal shape now; Enclave creation refusal under ad-hoc falls back
  to a non-exportable Keychain key and reports `storageClass: keychain`.
- Developer ID signing + notarization is what makes approval stable.
  Nothing here claims otherwise.

The launchctl path in `src-tauri/src/commands/agentsamd.rs` remains the
fallback for unsigned/dev builds and is unchanged.

## Shell commands

The Tauri shell supervises the helper through `src-tauri/src/rc_helper.rs`,
one short-lived process per operation, every wait bounded (5 s ready, 15 s
per request), the child killed and reaped on every path. Commands:
`rc_helper_status`, `rc_helper_service_register`,
`rc_helper_service_unregister`, all resolving to one status object
(service status, signing identity, key storage class and public thumbprint,
and `launchAgentStaged`). The shell deliberately exposes no key or power
command: the webview can never request a signature, and key creation stays
with enrollment (`src/remote-control/device-enrollment.js`).

`launchAgentStaged: false` means the LaunchAgent plist is missing from the
bundle, which makes `SMAppService` report `not_found` regardless of
signing. `npm run bundle:app:local` stages it (and skips the updater
archive, which needs `TAURI_SIGNING_PRIVATE_KEY`). `npm run bundle` builds that staged app and packages it with
`scripts/package-macos-dmg.sh`, which refuses an app without the plist and
verifies the copy inside the DMG. `bundle:app` does not stage yet: staging
changes the bundle after Tauri has signed the updater archive, so the updater
flow needs its own ordering.

Use `scripts/release-desktop.sh --signed-build` for a private Developer ID signed, notarized and updater-verified build. The public release path requires those same gates, plus a clean synchronized main. The staged AgentSam App Server is signed as a first-party sidecar and its packaged version and native source provenance must match the build.

## Bundle staging

Tauri cannot place files in `Contents/Library/LaunchAgents`. After
bundling, before updater artifacts:

```bash
node scripts/stage-rc-helper.mjs \
  --app /path/to/AgentSam.app \
  --helper /path/to/agentsam-rc-helper
```

Copies the plist (and the helper, when `--helper` points elsewhere),
re-signs inside-out (helper, then app) keeping the hardened runtime,
identifier and entitlements, and verifies with
`codesign --verify --deep --strict`. Identity from
`APPLE_SIGNING_IDENTITY`, else a valid keychain identity (by hash), else ad-hoc `-`.

## Mac verification (required before claiming live)

This foundation was built without a macOS toolchain in the loop; the
following must run on a real Mac and pass before any live claim:

```bash
cd packages/agentsam-desktop-shell/swift-rc-helper
swift build -c release
swift test
printf '%s\n' '{"v":1,"id":"1","command":"key.status"}' \
  '{"v":1,"id":"2","command":"key.ensure"}' \
  '{"v":1,"id":"3","command":"key.sign","payload":"aGVsbG8"}' \
  '{"v":1,"id":"4","command":"service.status"}' \
  '{"v":1,"id":"5","command":"power.hold","holdId":"smoke","reason":"smoke"}' \
  '{"v":1,"id":"6","command":"power.release","holdId":"smoke"}' \
  | .build/release/agentsam-rc-helper
```

Then, inside a staged `AgentSam.app`: `service.register` returns
`enabled` or `requires_approval`, the item appears under AgentSam in
Login Items, toggling it off is reflected by `service.status`, and
`key.ensure` reports the real `storageClass` for that Mac's signing
state. Verify the signature from `key.sign` against `publicKeyJWK`
with any ES256 verifier.
