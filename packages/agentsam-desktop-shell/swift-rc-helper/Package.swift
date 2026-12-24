// swift-tools-version:5.9
import PackageDescription

// AgentSam RC native helper: the always-on device-side owner of the
// enrolled device signing key, SMAppService background-service lifecycle,
// and scoped power assertions for AgentSam Remote Control.
//
// This is deliberately separate from the Swift island. The island is
// presentation-only and holds no auth by contract; this helper is the one
// native owner daemons (Go/Rust/Python/JS) request signatures from over a
// narrow JSON-lines IPC, so no daemon reimplements Secure Enclave or
// Keychain access. Private key material never leaves this process and is
// never written as plaintext: Secure Enclave where supported, otherwise a
// non-exportable Keychain key, otherwise an explicit error. There is no
// silent file fallback. See ../docs/rc-native-helper.md.
let package = Package(
    name: "AgentSamRCHelper",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "agentsam-rc-helper", targets: ["AgentSamRCHelper"]),
        .library(name: "AgentSamRCHelperCore", targets: ["AgentSamRCHelperCore"]),
    ],
    targets: [
        // Pure Foundation: IPC protocol, allowlist, JWK encoding, status
        // vocabulary. Testable without Security/ServiceManagement/IOKit.
        .target(name: "AgentSamRCHelperCore"),
        // CryptoKit/Security/ServiceManagement/IOKit layer. macOS only.
        .executableTarget(
            name: "AgentSamRCHelper",
            dependencies: ["AgentSamRCHelperCore"]
        ),
        .testTarget(
            name: "AgentSamRCHelperCoreTests",
            dependencies: ["AgentSamRCHelperCore"]
        ),
    ]
)
