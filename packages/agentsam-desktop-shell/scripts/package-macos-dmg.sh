#!/usr/bin/env bash
# Package a finished AgentSam.app into a DMG and verify the copy inside it.
# The app is never rebuilt or changed, so staged helpers and the signature are
# exactly what ships.
#   package-macos-dmg.sh [AgentSam.app] [output.dmg]
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || { echo "Run this on a Mac." >&2; exit 1; }
shell="$(cd "$(dirname "$0")/.." && pwd)"
app="${1:-$shell/src-tauri/target/release/bundle/macos/AgentSam.app}"
[[ "$app" == */AgentSam.app && -d "$app" ]] || { echo "AgentSam.app not found: $app" >&2; exit 1; }
version="$(defaults read "$(cd "$app" && pwd)/Contents/Info" CFBundleShortVersionString)"
arch="$(uname -m | sed 's/arm64/aarch64/;s/x86_64/x64/')"
out="${2:-$shell/src-tauri/target/release/bundle/dmg/AgentSam_${version}_${arch}.dmg}"
[[ "$out" == *.dmg ]] || { echo "Output must end in .dmg" >&2; exit 1; }
[[ -f "$app/Contents/Library/LaunchAgents/com.inneranimalmedia.agentsam-rc.plist" ]] \
  || { echo "This app is missing its background-service file. Build it with: npm run bundle:app:local" >&2; exit 1; }
codesign --verify --deep --strict "$app"

work="$(mktemp -d)"
mounted=""
cleanup() {
  [[ -z "$mounted" ]] || hdiutil detach -quiet "$work/mount" || hdiutil detach -quiet -force "$work/mount" || return
  rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$work/stage" "$work/mount" "$(dirname "$out")"
ditto "$app" "$work/stage/AgentSam.app"
ln -s /Applications "$work/stage/Applications"

# macOS can scan the fresh volume and fail the first attempt with "Resource busy".
for attempt in 1 2 3 4 5; do
  if hdiutil create -quiet -volname AgentSam -srcfolder "$work/stage" -ov -format UDZO "$work/AgentSam.dmg"; then break; fi
  [[ "$attempt" != 5 ]] || { echo "Could not create the DMG after 5 attempts." >&2; exit 1; }
  sleep $((attempt * 3))
done

hdiutil verify -quiet "$work/AgentSam.dmg"
hdiutil attach -quiet -readonly -nobrowse -mountpoint "$work/mount" "$work/AgentSam.dmg"
mounted=1
[[ "$(readlink "$work/mount/Applications")" == /Applications ]]
codesign --verify --deep --strict "$work/mount/AgentSam.app"
cmp "$app/Contents/Info.plist" "$work/mount/AgentSam.app/Contents/Info.plist"
cmp "$app/Contents/MacOS/agentsam-rc-helper" "$work/mount/AgentSam.app/Contents/MacOS/agentsam-rc-helper"
hdiutil detach -quiet "$work/mount"
mounted=""
mv -f "$work/AgentSam.dmg" "$out"
echo "$out"
