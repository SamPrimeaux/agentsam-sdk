#!/usr/bin/env bash
# Package the final, already staged and signed app. Never rebuild or mutate it.
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || { echo "macOS required" >&2; exit 1; }
[[ $# == 2 ]] || { echo "Usage: package-macos-dmg.sh app-path output.dmg" >&2; exit 1; }
app="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
out="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
[[ "$app" == */AgentSam.app && -d "$app" && "$out" == *.dmg && ! -e "$out" ]] || { echo "Invalid app or occupied output path" >&2; exit 1; }
codesign --verify --deep --strict "$app"
work="$(mktemp -d)"
mounted=0
cleanup() {
  if [[ "$mounted" == 1 ]]; then hdiutil detach "$work/mount" >/dev/null || return; fi
  rm -rf "$work"
}
trap cleanup EXIT
mkdir "$work/stage" "$work/mount"
ditto "$app" "$work/stage/AgentSam.app"
ln -s /Applications "$work/stage/Applications"
hdiutil create -quiet -volname AgentSam -srcfolder "$work/stage" -format UDZO "$work/AgentSam.dmg"
hdiutil verify "$work/AgentSam.dmg"
hdiutil attach -readonly -nobrowse -mountpoint "$work/mount" "$work/AgentSam.dmg"
mounted=1
[[ "$(readlink "$work/mount/Applications")" == /Applications ]]
codesign --verify --deep --strict "$work/mount/AgentSam.app"
# The signed executable and bundle metadata must be the staged release inputs.
cmp "$app/Contents/Info.plist" "$work/mount/AgentSam.app/Contents/Info.plist"
cmp "$app/Contents/MacOS/agentsam-rc-helper" "$work/mount/AgentSam.app/Contents/MacOS/agentsam-rc-helper"
hdiutil detach "$work/mount"
mounted=0
mv "$work/AgentSam.dmg" "$out"
