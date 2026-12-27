# AgentSam native Apple preview

This is a SwiftUI macOS 14+/iOS 17+ companion for the **existing** Local
Studio installation and account. It does not replace the distributed desktop
shell, daemon, RC protocol, or server authority. Server origin is selected by
the user. The native app uses existing account sessions and inventory routes,
not hard-coded machine IDs or account credentials.

## Verify

```sh
swift test --jobs 2
xcodebuild -project AgentSamNative.xcodeproj -scheme AgentSamNative \
  -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project AgentSamNative.xcodeproj -scheme AgentSamNative \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

Unsigned builds test compilation only. A real signed Apple installation is
needed to verify Keychain/Secure Enclave enrollment, Face ID/Touch ID,
Accessibility consent, ScreenCaptureKit picker, and widget group access.

## On This Device

- Local approval keys are account/origin scoped, nonexportable Secure Enclave
  keys with current-biometry access control. The foreground prompt signs
  exact action/resource/audience/nonce/deadline; one-shot verification rejects
  expiry, substitution, and replay. No software-key or password fallback.
  This is deliberately **not** hosted machine enrollment or hosted approval
  authority. The hosted approval list is read-only until an independently
  authorized server challenge and key registration/consumption protocol exists.
  No changes to the existing agentsamd enrollment or hosted device registry.
- The macOS picker selects one window or display, captures one screenshot,
  displays its status and in-memory preview, and clears it on leaving the view.
  No screen stream, background capture, clipboard or automatic upload. AX
  permission is requested only from the user. The one supported mutation
  raises a reviewed focused window after a signed biometric approval and
  rechecks the same process/window before executing.
- Core ML loads a local user-selected scalar-input model, using its supported
  compute units. Metal runs an actual small GPU dispatch; this is not a claim
  that an arbitrary Core ML or language model ran on GPU/ANE. No model download.
- Virtualization is an explicit, bounded Linux guest factory, read-only disk by
  default, no networking or shared host directories. Choose compatible
  kernel/disk files, review, then start. A real guest boot requires signed
  virtualization entitlement; no guest image is bundled. Optional IOKit
  idle-sleep prevention is only held while starting a guest and always released
  when startup returns or throws. No persistent caffeinate process.
- WidgetKit is embedded on macOS and iOS. It reads only anonymous, expiring
  status counts, does not store account credentials or task content, and taps
  through to read-only approval review. Counts are unknown on endpoint failure
  or at the bounded approval-list limit. The App Intent opens AgentSam; no
  privileged action is performed from a widget or Shortcut.

## Signing / shared widget state

Use your own Apple Developer team and register the preview bundle identifiers
(or substitute your organization's identifiers for both targets) and one shared
App Group. The Xcode target supports explicit build setting overrides:

- `DEVELOPMENT_TEAM`: your team
- `AGENTSAM_WIDGET_APP_GROUP`: an App Group provisioned for both targets
- `AGENTSAM_MAC_ENTITLEMENTS=App/AgentSamNative-macOS.entitlements`
- `AGENTSAM_IOS_ENTITLEMENTS=App/AgentSamNative-iOS.entitlements`
- `AGENTSAM_WIDGET_ENTITLEMENTS=Widget/AgentSamStatusWidget.entitlements`

The app group is intentionally unset by default. The widget shows an unavailable
status until a real shared group has been configured; it never fabricates live
status. The Mac app is not sandboxed in this preview (desktop interaction and
explicit selected files are user-controlled); distribution policy and signed
device acceptance require review. No automatic permission changes or production
deployment are part of these builds.
