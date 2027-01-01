# Embedded extension engine acceptance

2027-01-01, Apple silicon macOS. The existing application is Tauri 2 with
WKWebView. No engine transition is included in this change.

## CEF

Inspected the downloaded `tauri-runtime-cef 3.0.0-alpha.8` crate, specifically
`src/webview.rs`. The runtime explicitly documents that the CEF extension
loading API was removed; its browser extension enablement and extension path
options do not implement extension installation. This release cannot satisfy
the acceptance requirements and is not a drop-in Tauri 2 replacement.

## WKWebExtensionController

A minimal original MV3 fixture tests whether WebKit can load an unpacked
extension context and run its packaged popup page script. Reproduce on the
Mac from the repository root (a macOS SDK supporting WKWebExtension is needed):

```sh
fixture=packages/agentsam-desktop-shell/test/fixtures/wkextension
out="$(mktemp -d)"
swiftc -parse-as-library -module-cache-path "$out/cache" "$fixture/Probe.swift" -o "$out/probe"
"$out/probe" "$PWD/$fixture/extension"
```

Observed via the existing Mac terminal runtime:
```
EXTENSION_LOADED errors=1 contextErrors=1
EXTENSION_PAGE_SCRIPT_EXECUTED
```

Exit 0; execution receipt `exec_32a9efbaaa4e41a992eb`. The sandboxed shell
probe instead did not observe the marker. The errors in the successful
probe remain unexplained. This is partial engine evidence, not an AgentSam
integration or Web Store acceptance test. The test does not establish
installation from the Web Store, arbitrary Chrome extension compatibility,
a real toolbar popup, content script injection, persistent storage across
relaunch, native IPC exclusion for extension pages, or signing/notarization.
An in-app install control must not be presented as functioning until those
requirements are verified. No new engine or native extension privilege is
enabled here.
