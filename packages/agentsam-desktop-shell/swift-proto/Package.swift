// swift-tools-version: 6.1
import PackageDescription

let package = Package(
    name: "AgentSamProto",
    platforms: [.macOS(.v13), .iOS(.v16)],
    products: [.library(name: "AgentSamProto", targets: ["AgentSamProto"])],
    dependencies: [.package(url: "https://github.com/apple/swift-protobuf.git", exact: "1.44.0")],
    targets: [
        .target(name: "AgentSamProto", dependencies: [.product(name: "SwiftProtobuf", package: "swift-protobuf")]),
        .testTarget(name: "AgentSamProtoTests", dependencies: ["AgentSamProto"], resources: [.copy("Fixtures")])
    ]
)
