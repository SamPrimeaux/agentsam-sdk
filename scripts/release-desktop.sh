#!/usr/bin/env bash
# Build and verify AgentSam.app and its installer on a Mac.
# Default publication is restricted to a clean, synchronized main.
#   --build-only   local verification artifacts (not for distribution)
#   --signed-build   notarized installer and signed updater archive, no publication
set -euo pipefail
cd "$(dirname "$0")/.."

[ "$(uname -s)" = "Darwin" ] || { echo "Run this on a Mac." >&2; exit 1; }
mode="${1:---publish}"
shell="packages/agentsam-desktop-shell"
case "$mode" in
  --publish)
    gh auth status >/dev/null
    git fetch -q origin main
    [[ "$(git branch --show-current)" == main && -z "$(git status --porcelain)" && "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || { echo "Release from a clean checkout of origin/main." >&2; exit 1; }
    ;;
  --build-only) ;;
  --signed-build) ;;
  *) echo "Use --build-only, --signed-build, or --publish." >&2; exit 1 ;;
esac

# A public release must undergo the same distribution-signing, notarization
# and updater-verification gates as a private signed release candidate.
if [[ "$mode" == --signed-build || "$mode" == --publish ]]; then
  : "${APPLE_NOTARY_PROFILE:?Configure the existing Apple notary keychain profile}"
  : "${TAURI_SIGNING_PRIVATE_KEY:?Load the existing updater signing key from the release vault}"
  [[ -s "$shell/update-signing.key.pub" ]] || { echo "Existing updater public key required; do not rotate it." >&2; exit 1; }
  command -v minisign >/dev/null || { echo "minisign is required to verify updater signature against the embedded public key." >&2; exit 1; }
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
app="$shell/src-tauri/target/release/bundle/macos/AgentSam.app"
if [[ "$mode" == --signed-build || "$mode" == --publish ]]; then
  codesign -dv --verbose=4 "$app" 2>&1 | grep '^Authority=Developer ID Application:' >/dev/null
  ditto -c -k --keepParent "$app" "$out/notary-app.zip"
  xcrun notarytool submit "$out/notary-app.zip" --keychain-profile "$APPLE_NOTARY_PROFILE" --wait
  xcrun stapler staple "$app"
  xcrun stapler validate "$app"
  rm "$out/notary-app.zip"
fi
codesign --verify --deep --strict "$app"
node "$shell/scripts/verify-app-bundle.mjs" "$app" "$shell/manifests/local-studio.json" > "$out/bundle-evidence.json"
node --input-type=module - "$out/bundle-evidence.json" "$(git rev-parse HEAD)" "$mode" <<'JS'
import fs from 'node:fs';
const [file, commit, mode] = process.argv.slice(2);
const provenance = JSON.parse(fs.readFileSync(file, 'utf8')).evidence.app_server;
if (!provenance || provenance.source_commit !== commit || (mode !== '--build-only' && provenance.source_dirty)) {
  throw Error('native_app_server_source_provenance_mismatch');
}
JS
expected_app_server_version="$(node -p 'require(process.argv[1]).evidence.app_server.version' "$out/bundle-evidence.json")"
actual_app_server_version="$("$app/Contents/MacOS/agentsam-app-server" --version)"
[[ "$actual_app_server_version" == "agentsam-app-server $expected_app_server_version" ]] || { echo 'Bundled app-server version mismatch.' >&2; exit 1; }
COPYFILE_DISABLE=1 tar -czf "$out/$name" -C "$(dirname "$app")" AgentSam.app
dmg="AgentSam_${version}_${arch}.dmg"
bash "$shell/scripts/package-macos-dmg.sh" "$app" "$out/$dmg"
if [[ "$mode" == --signed-build || "$mode" == --publish ]]; then
  xcrun notarytool submit "$out/$dmg" --keychain-profile "$APPLE_NOTARY_PROFILE" --wait
  xcrun stapler staple "$out/$dmg"
  xcrun stapler validate "$out/$dmg"
  hdiutil verify "$out/$dmg"
  # Round-trip the updater archive before signing: the original app and the
  # app distributed in the tarball must both retain valid notarization.
  mkdir "$out/archive-check"
  tar -xzf "$out/$name" -C "$out/archive-check"
  codesign --verify --deep --strict "$out/archive-check/AgentSam.app"
  xcrun stapler validate "$out/archive-check/AgentSam.app"
  rm -rf "$out/archive-check"
  "$shell/node_modules/.bin/tauri" signer sign "$out/$name"
  # Tauri stores base64-encoded minisign documents. Verify against the public
  # key actually embedded in this app, rather than trusting a signing exit code.
  node --input-type=module - "$shell/src-tauri/tauri.conf.json" "$out/$name.sig" "$out" <<'JS'
import fs from 'node:fs';
import path from 'node:path';
const [config, sig, out] = process.argv.slice(2);
const pub = JSON.parse(fs.readFileSync(config, 'utf8')).plugins?.updater?.pubkey;
if (!pub) throw Error('missing_embedded_updater_key');
fs.writeFileSync(path.join(out, 'verify.pub'), Buffer.from(pub, 'base64'));
fs.writeFileSync(path.join(out, 'verify.sig'), Buffer.from(fs.readFileSync(sig, 'utf8').trim(), 'base64'));
JS
  minisign -Vm "$out/$name" -p "$out/verify.pub" -x "$out/verify.sig"
  rm "$out/verify.pub" "$out/verify.sig"
  (cd "$out" && shasum -a 256 "$name" "$name.sig" "$dmg" > SHA256SUMS.txt)
else
  (cd "$out" && shasum -a 256 "$name" "$dmg" > SHA256SUMS.txt)
fi
echo "Built $out ($mode)."

if [[ "$mode" == --publish ]]; then
  git fetch -q origin main
  [[ "$(git branch --show-current)" == main && -z "$(git status --porcelain)" && "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || { echo "Release source changed during build; refusing publication." >&2; exit 1; }
  tag="local-studio-v$version"
  if gh release view "$tag" >/dev/null 2>&1; then
    echo "Release $tag already exists; bump the desktop version rather than replacing published assets." >&2
    exit 1
  fi
  gh release create "$tag" "$out/$name" "$out/$name.sig" "$out/$dmg" "$out/SHA256SUMS.txt" "$out/bundle-evidence.json" --target "$(git rev-parse HEAD)" --title "AgentSam $version" --notes "AgentSam.app for macOS ($arch)."
fi
