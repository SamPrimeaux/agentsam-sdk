#!/usr/bin/env bash
# Build AgentSam.app from the current main and publish it, so that
# `curl .../install/app | bash` picks it up. Run on a Mac with gh signed in.
#   --build-only   build and package from the current checkout, publish nothing
set -euo pipefail
cd "$(dirname "$0")/.."

[ "$(uname -s)" = "Darwin" ] || { echo "Run this on a Mac." >&2; exit 1; }
build_only=""
[ "${1:-}" = "--build-only" ] && build_only=1
if [ -z "$build_only" ]; then
  gh auth status >/dev/null
  git fetch -q origin main
  if [ -n "$(git status --porcelain)" ] || [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
    echo "Release from a clean checkout of origin/main." >&2
    exit 1
  fi
fi

npm ci --no-audit --no-fund
npm run build:contracts
for app in cad-creator local-studio design-canvas; do
  npm ci --prefix "apps/$app" --no-audit --no-fund
done
node apps/local-studio/scripts/link-local-sdk.mjs
npm ci --prefix packages/agentsam-desktop-shell --no-audit --no-fund
npm run --prefix packages/agentsam-desktop-shell bundle:app:local

version="$(node -p 'require("./packages/agentsam-desktop-shell/src-tauri/tauri.conf.json").version')"
arch="$(uname -m | sed 's/arm64/aarch64/;s/x86_64/x64/')"
name="AgentSam_${version}_${arch}.app.tar.gz"
out="$(mktemp -d)"
COPYFILE_DISABLE=1 tar -czf "$out/$name" -C packages/agentsam-desktop-shell/src-tauri/target/release/bundle/macos AgentSam.app
# The .dmg is made from the same staged bundle, after the helper was added to it.
dmg="AgentSam_${version}_${arch}.dmg"
bash packages/agentsam-desktop-shell/scripts/package-macos-dmg.sh \
  packages/agentsam-desktop-shell/src-tauri/target/release/bundle/macos/AgentSam.app "$out/$dmg"
(cd "$out" && shasum -a 256 "$name" "$dmg" > SHA256SUMS.txt)

if [ -n "$build_only" ]; then
  echo "Built $out/$name and $out/$dmg (not published)."
  exit 0
fi

git fetch -q origin main
[ -z "$(git status --porcelain)" ] && [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "Release source changed during build; refusing publication." >&2; exit 1; }
tag="local-studio-v$version"
if gh release view "$tag" >/dev/null 2>&1; then
  echo "Release $tag already exists; bump the desktop version rather than replacing published assets." >&2
  exit 1
fi
gh release create "$tag" "$out/$name" "$out/$dmg" "$out/SHA256SUMS.txt" \
  --target "$(git rev-parse HEAD)" --title "AgentSam $version" --notes "AgentSam.app for macOS ($arch)."
