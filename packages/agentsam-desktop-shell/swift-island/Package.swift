// swift-tools-version:5.9
import PackageDescription

// AgentSam Swift island: native macOS presentation (menu bar extra +
// UserNotifications with actions) for the Tauri desktop shell.
//
// Alliance, not rewrite: the Rust/Tauri shell stays host (windows, menus in
// menu.rs, tray fallback, daemon sidecar, updater, auth/session). This helper
// owns no state, no auth, and no tools. It renders what the host pushes over
// a narrow JSON-lines bridge and reports user actions back as command ids
// owned by the frontend registry (native-commands.ts). See
// ../docs/swift-island.md for the ownership contract.
let package = Package(
    name: "AgentSamIsland",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "agentsam-swift-island", targets: ["AgentSamIsland"]),
        .library(name: "AgentSamIslandCore", targets: ["AgentSamIslandCore"]),
    ],
    targets: [
        // Pure Foundation: bridge protocol, allowlist, menu model. Testable
        // without AppKit and without a bundle.
        .target(name: "AgentSamIslandCore"),
        // AppKit/UserNotifications presentation layer. macOS only.
        .executableTarget(
            name: "AgentSamIsland",
            dependencies: ["AgentSamIslandCore"]
        ),
        .testTarget(
            name: "AgentSamIslandCoreTests",
            dependencies: ["AgentSamIslandCore"]
        ),
    ]
)
