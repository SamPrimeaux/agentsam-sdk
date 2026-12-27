# AgentSamProto
Native iOS/macOS message and enum types generated from protocol/rpc/v1.
No gRPC or Connect transport dependency. The existing RC helper remains a
JSONL stdio client; the runtime gRPC server is opt-in, authenticated and local.

Regenerate: from protocol/rpc, run buf generate --template buf.gen.swift.yaml.
Conformance: swift test --package-path packages/agentsam-desktop-shell/swift-proto.
The exec-request fixture comes from the Node protobuf binding.
