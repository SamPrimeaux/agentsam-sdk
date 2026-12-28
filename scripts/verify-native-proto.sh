#!/usr/bin/env bash
# Verify generated native bindings without rewriting the release worktree.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/protocol"
cp -R "$root/protocol/rpc" "$tmp/protocol/rpc"
(
  cd "$tmp/protocol/rpc"
  buf lint
  buf build
  buf generate --template buf.gen.go.yaml
  buf generate --template buf.gen.swift.yaml
)
diff -r "$root/apps/agentsam-go-worker/runtime/internal/rpcpb" "$tmp/apps/agentsam-go-worker/runtime/internal/rpcpb"
diff -r "$root/packages/agentsam-desktop-shell/swift-proto/Sources/AgentSamProto/Generated" "$tmp/packages/agentsam-desktop-shell/swift-proto/Sources/AgentSamProto/Generated"
echo "Go and Swift protobuf bindings are deterministic and current."
