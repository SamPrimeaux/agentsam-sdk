#!/usr/bin/env bash
# Test a committed revision, never the caller's possibly dirty worktree.
# Usage: bash scripts/test-runtime-container.sh [revision] [--apple]
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
rev=$(git rev-parse "${1:-HEAD}^{commit}")
apple="${2:-}"
if [[ -n "$apple" && "$apple" != --apple ]]; then
  echo "Unknown option: $apple" >&2; exit 2
fi
ctx=$(mktemp -d)
trap 'rm -rf "$ctx"' EXIT
mkdir "$ctx/repo"
git archive "$rev" apps/agentsam-go-worker/runtime native/agentsam-machine python \
  test/conformance test/fixtures packages/agentsam-contracts/schemas packages/runtime-protocol \
  packages/agentsam-vault packages/agentsam-errors protocol contracts apps/local-studio/backend/worker \
  apps/local-studio/backend/migrations apps/ecommerce-cms-agentsam/cms-editor/fixtures package.json |
  tar -xf - -C "$ctx/repo"
mkdir -p "$ctx/repo/node_modules/@inneranimalmedia"
ln -s ../../packages/agentsam-vault "$ctx/repo/node_modules/@inneranimalmedia/agentsam-vault"
ln -s ../../packages/agentsam-errors "$ctx/repo/node_modules/@inneranimalmedia/agentsam-errors"
git show "$rev:test/conformance/container.Dockerfile" > "$ctx/Dockerfile"
tag="agentsam-acceptance:${rev:0:12}"
docker build --build-arg "REVISION=$rev" --tag "$tag" "$ctx"
docker image inspect "$tag" --format '{{.Id}} {{.Architecture}}'
docker run --rm "$tag"
if [[ "$apple" == --apple ]]; then
  docker image save --output "$ctx/acceptance.tar" "$tag"
  container image load --input "$ctx/acceptance.tar"
  container run --rm --cpus 4 --memory 4g "$tag"
fi
