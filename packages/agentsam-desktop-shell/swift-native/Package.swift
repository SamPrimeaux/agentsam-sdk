// swift-tools-version: 5.9
import PackageDescription

// Native consumers reuse Local Studio's Identity, sessions and runtime APIs.
// This is an Apple transport/presentation foundation, not an execution engine.
let package = Package(
    name: "AgentSamApple",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [.library(name: "AgentSamAppleCore", targets: ["AgentSamAppleCore"])],
    targets: [
        .target(name: "AgentSamAppleCore"),
        .testTarget(name: "AgentSamAppleCoreTests", dependencies: ["AgentSamAppleCore"]),
    ]
)
