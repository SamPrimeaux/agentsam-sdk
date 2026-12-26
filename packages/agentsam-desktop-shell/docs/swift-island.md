# Swift island — menu bar extra + native notifications

Swift/SwiftUI owns native Apple presentation; Rust owns the portable host and
validated operations. The existing Rust/Tauri shell stays host; a Swift helper
(`swift-island/`, product `agentsam-swift-island`) owns only the macOS
presentation AppKit/UserNotifications do better than a webview: the menu bar
extra, native SwiftUI status window, and notifications with actions. It is failure-isolated as its own
process — if it is absent or exits, the shell's Tauri tray and notification
plugin carry the product exactly as before.

## Ownership (extend, never compete)

| Concern | Owner |
|---|---|
| Windows, app menu structure/behavior | `src-tauri/src/menu.rs` (+ `docs/native-menu-matrix.md`) |
| Command ids and what they do | frontend registry `apps/local-studio/frontend/src/lib/commands/native-commands.ts` |
| Global hotkey quick capture | `src-tauri/src/quick_capture.rs` (`CmdOrCtrl+Shift+Space` → `chat.quick_capture`) |
| Menu bar extra, native status window, notification presentation/actions | Swift island (`swift-island/Sources/AgentSamIsland/main.swift`) |
| Bridge protocol, allowlist, menu model | `swift-island/Sources/AgentSamIslandCore/Bridge.swift` |
| Spawning, validation, dispatch, fallback | `src-tauri/src/swift_island.rs` |
| Account/session/auth, daemon, tools | existing shell/product layers — the island holds none of it |

## Bridge contract (v1, JSON lines over stdin/stdout)

Host → island: `state {unreadCount, signedIn}` (the same account-bound
snapshot that feeds the tray, pushed from `sync_native_notifications`),
`notify {id, title, body}`, `shutdown`.

Island → host: `ready`/`status {notifications, reason}` (truthful
authorization state), `command {command}`, `host_action {open|quit}`,
`notification_action {notificationId, action}`,
`notification_result {notificationId, delivered, reason}`, `error`.

Rules:

- The island may only emit command ids on the allowlist
  (`chat.quick_capture`, `chat.new`, `settings.open`, `app.check_updates`,
  `shell.new_terminal`, `view.open_terminal`). The list exists in Swift and
  Rust, both sides enforce it, and `scripts/swift-island-contract.test.mjs`
  asserts the lists match and every id exists in the frontend registry.
- Quick Capture from the island menu or a notification action converges on
  the same `quick_capture::trigger` as the global hotkey, tray item, and
  File menu item. One path, no second capture logic.
- Notification actions are Open and Quick Capture. Approve/deny/reply land
  only when the registry grows a real approval command; the island never
  invents semantics the product does not have.
- Frames are bounded to 16 KiB (UTF-8 JSON, excluding newline). Both sides reject malformed or oversized frames. Host writes use a bounded off-main queue; Swift stdout is serialized off the UI thread. State is replayed on helper readiness. The status window distinguishes connecting from signed-out and only projects the existing account snapshot.
- Native commands are queued per window until its frontend listener acknowledges readiness; no timing-based command delivery.
- One menu bar presence: when the island's `ready` arrives the host removes
  the Tauri tray; if the helper exits, the host restores it.

## Signing and fallback (by design)

Ad-hoc signing (`signingIdentity: "-"`) is the current shipping identity
until revenue justifies Developer ID. The design works with it:

- Bundled via Tauri `externalBin`, the helper sits in `Contents/MacOS` and
  is signed with the app; notifications attribute to the app bundle.
- `prepare-sidecars.mjs` builds the island only for darwin targets on a
  darwin host with a Swift toolchain; `build-brand.mjs` bundles it only when
  that binary exists. Other builds simply have no island and keep the tray.
- Run loose (`swift run`, no bundle identity) the menu bar extra works and
  notifications report `unavailable` — `UNUserNotificationCenter` is never
  touched without a bundle, so there is no trap and no false claim.
- Denied/unavailable notifications route back to the existing notification
  plugin in `tray.rs`. `native_capabilities` reports
  `desktop.swift_island` / `desktop.native_notification_actions` from the
  helper's actual `ready`/`status` events, never from file presence alone.
- Dev override: `AGENTSAM_SWIFT_ISLAND_PATH=/path/to/agentsam-swift-island`.

## Build and test

```sh
npm run build:swift-island   # swift build -c release (macOS)
npm run test:swift-island    # Swift core tests (macOS)
node --test scripts/swift-island-contract.test.mjs   # cross-language contract, any OS
```

CI: `.github/workflows/swift-island.yml` (macOS) runs the Swift tests, a
release build, and `cargo check`/`cargo test` for the shell when island or
shell sources change.

## Sam click-through (packaged build)

1. Build/bundle as usual on the Mac (`prepare-sidecars` logs
   `bundled Swift island: …`; `build-brand` logs it bundled for the target).
2. Launch: one menu bar extra (sparkles + unread count), no duplicate tray.
   Header shows connecting until a snapshot arrives, then signed-in/unread truth; Native Status opens the SwiftUI status window. Open Dashboard, Quick Capture, New
   Chat, terminals, Settings, Check for Updates, Quit all act.
3. First launch may prompt for notification permission (the app's prompt).
   Allow: a high/urgent inbox alert banners with Open / Quick Capture
   actions; Quick Capture starts a fresh chat with composer focused.
   Deny: alerts still arrive via the previous plugin path, menu extra stays.
4. `CmdOrCtrl+Shift+Space` from another app still quick-captures (unchanged).
5. Kill the helper (`pkill agentsam-swift-island`): Tauri tray reappears,
   app keeps running.

Not in this slice: Touch ID/Keychain, full native workspace window, Services
menu, App Intents/Shortcuts, Spotlight — later tiers of the native plan,
each its own island on this bridge.
