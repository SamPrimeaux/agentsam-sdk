#!/usr/bin/env bash
# AgentSam installer — npm bootstrap mode (standalone SEA artifacts come later).
# Served from https://agentsam.inneranimalmedia.com/install
# Product identity is always explicit: --app-id <id> (or legacy --app alias).
# Never inject a silent default app into the installer body.
set -euo pipefail

ROOT_PACKAGE="${AGENTSAM_PACKAGE:-@inneranimalmedia/agentsam-sdk}"
PACKAGE="$ROOT_PACKAGE"
CHANNEL="${AGENTSAM_CHANNEL:-latest}"
VERSION=""
APP_SELECTOR=""
APP_PACKAGE=""
APP_BIN=""
INSTALL_ROOT="${AGENTSAM_HOME:-$HOME/.agentsam}"
BIN_DIR="${AGENTSAM_BIN_DIR:-$HOME/.local/bin}"
MODE="npm-global"
# The /install/<app> routes fill this in; an explicit --app always wins.
PATH_APP=""

usage() {
  cat <<'EOF'
AgentSam installer

  curl -fsSL https://agentsam.inneranimalmedia.com/install/app | bash   # AgentSam.app (macOS)
  curl -fsSL https://agentsam.inneranimalmedia.com/install | bash
  curl -fsSL https://agentsam.inneranimalmedia.com/install | bash -s -- --version 2.6.11
  curl -fsSL https://agentsam.inneranimalmedia.com/install | bash -s -- --app-id local-studio
  curl -fsSL https://agentsam.inneranimalmedia.com/install | bash -s -- --app ecommerce
  curl -fsSL https://agentsam.inneranimalmedia.com/install | bash -s -- --channel beta

Flags:
  --version <ver>   Install a specific npm package version
  --channel <name>  latest|beta (npm dist-tag)
  --app-id <id>     Stable app id (local-studio|cad-creator|ecommerce-cms-agentsam|database-editor)
  --app <alias>     Alias: desktop (AgentSam.app)|studio|cad|cms|commerce|ecommerce|database (cms -> Ecommerce CMS)
  --prefix <dir>    Legacy wrapper bin directory (default: ~/.local/bin)
  --help            Show this help
EOF
}

select_app() {
  case "$1" in
    desktop|app)
      APP_SELECTOR="desktop"
      return 0
      ;;
    cad|cad-creator)
      APP_SELECTOR="cad-creator"
      APP_PACKAGE="@inneranimalmedia/agentsam-cad-creator"
      APP_BIN="agentsam-cad-creator"
      ;;
    studio|local-studio)
      APP_SELECTOR="local-studio"
      APP_PACKAGE="@inneranimalmedia/agentsam-local-studio"
      APP_BIN="agentsam-studio"
      ;;
    cms|commerce|ecommerce|ecommerce-cms-agentsam)
      APP_SELECTOR="ecommerce-cms-agentsam"
      APP_PACKAGE="@inneranimalmedia/ecommerce-cms-agentsam"
      APP_BIN="agentsam-ecommerce"
      ;;
    database|database-editor)
      APP_SELECTOR="database-editor"
      APP_PACKAGE="@inneranimalmedia/agentsam-database-editor"
      APP_BIN="agentsam-database-editor"
      ;;
    *)
      echo "unknown app: $1 (expected studio, cad, cms, ecommerce, database-editor, or a known --app-id)" >&2
      exit 2
      ;;
  esac
  PACKAGE="$APP_PACKAGE"
}

require_value() {
  if [ "$#" -lt 2 ] || [ -z "$2" ]; then
    echo "$1 requires a value" >&2
    exit 2
  fi
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version) require_value "$@"; VERSION="$2"; shift 2 ;;
    --channel) require_value "$@"; CHANNEL="$2"; shift 2 ;;
    --app-id|--app) require_value "$@"; select_app "$2"; shift 2 ;;
    --prefix) require_value "$@"; BIN_DIR="$2"; shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) echo "unknown flag: $1" >&2; usage; exit 2 ;;
  esac
done

if [ -z "$APP_SELECTOR" ] && [ -n "$PATH_APP" ]; then
  select_app "$PATH_APP"
fi

printf '\nAgentSam installer\n\n'

OS="$(uname -s)"
ARCH="$(uname -m)"
printf '  OS      %s\n' "$OS"
printf '  arch    %s\n' "$ARCH"

case "$OS-$ARCH" in
  Darwin-arm64|Darwin-x86_64|Linux-x86_64|Linux-aarch64|Linux-arm64) ;;
  *)
    echo "Unsupported platform: $OS $ARCH" >&2
    exit 1
    ;;
esac

# AgentSam.app carries its own runtime: no Node or npm needed.
install_desktop() {
  if [ "$OS" != "Darwin" ]; then
    echo "AgentSam.app is macOS only." >&2
    exit 1
  fi
  local suffix="aarch64"
  [ "$ARCH" = "x86_64" ] && suffix="x64"
  local tag='local-studio-v[^/"]*'
  [ -n "$VERSION" ] && tag="local-studio-v${VERSION//./\\.}(-[^/\"]*)?"
  local api="${AGENTSAM_RELEASES_API:-https://api.github.com/repos/SamPrimeaux/agentsam-sdk/releases?per_page=50}"
  local releases url
  releases="$(curl -fsSL "$api")"
  # Newest release first; take the first one with an app archive for this chip.
  url="$(printf '%s' "$releases" |
    grep -oE "https://[^\"]*/${tag}/[^\"/]*_${suffix}\.app\.tar\.gz\"" |
    sed -n '1s/"$//p' || true)"
  if [ -z "$url" ]; then
    echo "No AgentSam.app release found for ${suffix}${VERSION:+ version $VERSION}." >&2
    exit 1
  fi

  local work name expected actual
  work="$(mktemp -d)"
  trap "rm -rf '$work'" EXIT
  name="${url##*/}"
  echo "Downloading $url"
  curl -fL --progress-bar "$url" -o "$work/$name"
  curl -fsSL "${url%/*}/SHA256SUMS.txt" -o "$work/SHA256SUMS.txt"
  expected="$(awk -v f="$name" '$2 == f { print $1 }' "$work/SHA256SUMS.txt")"
  actual="$(shasum -a 256 "$work/$name" | awk '{ print $1 }')"
  if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
    echo "Checksum mismatch for $name; nothing was installed." >&2
    exit 1
  fi

  mkdir "$work/unpacked"
  tar -xzf "$work/$name" -C "$work/unpacked"
  local app
  app="$(find "$work/unpacked" -maxdepth 1 -name '*.app' | head -n 1)"
  if [ -z "$app" ]; then
    echo "The archive has no .app bundle." >&2
    exit 1
  fi
  codesign --verify --deep --strict "$app"

  local dest="${AGENTSAM_APPLICATIONS_DIR:-/Applications}"
  [ -w "$dest" ] || dest="$HOME/Applications"
  mkdir -p "$dest"
  local target="$dest/${app##*/}"
  # Stage beside the target, then swap, so a failed copy keeps the old app.
  rm -rf "$target.new" "$target.old"
  cp -R "$app" "$target.new"
  [ -d "$target" ] && mv "$target" "$target.old"
  mv "$target.new" "$target"
  rm -rf "$target.old"

  # The pre-rename app shares this bundle id; move it aside (recoverable).
  local legacy="$dest/AgentSam Local Studio.app"
  if [ "${app##*/}" = "AgentSam.app" ] && [ -d "$legacy" ]; then
    mkdir -p "$HOME/.Trash"
    mv "$legacy" "$HOME/.Trash/AgentSam Local Studio $(date +%Y%m%d%H%M%S).app"
    echo "Moved the old 'AgentSam Local Studio.app' to the Trash."
  fi

  local tagname="${url%/*}"
  mkdir -p "$INSTALL_ROOT"
  printf '{"schema":"agentsam.install.v2","distribution":"desktop-app","release":"%s","sha256":"%s","path":"%s"}\n' \
    "${tagname##*/}" "$actual" "$target" > "$INSTALL_ROOT/desktop-receipt.json"

  echo
  echo "✓ Installed $target (${tagname##*/})"
  echo "  Quit AgentSam first if it was open, then launch it from Applications."
}

if [ "$APP_SELECTOR" = "desktop" ]; then
  install_desktop
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo
  echo "Node.js is required by this AgentSam release."
  echo "Install Node 22+ and rerun this installer."
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "npm was not found." >&2
  exit 1
fi

NODE_VERSION="$(node -p 'process.versions.node')"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "AgentSam requires Node 22 or newer (found $NODE_VERSION)." >&2
  exit 1
fi

printf '  Node    %s\n' "$NODE_VERSION"
printf '  mode    %s\n' "$MODE"
printf '  package %s\n' "$PACKAGE"
if [ -n "$APP_SELECTOR" ]; then
  printf '  app_id  %s\n' "$APP_SELECTOR"
fi

REQUESTED="$CHANNEL"
SPEC="$PACKAGE@$CHANNEL"
if [ -n "$VERSION" ]; then
  REQUESTED="$VERSION"
  SPEC="$PACKAGE@$VERSION"
fi

echo
echo "Installing $SPEC ..."
npm install --global "$SPEC"

mkdir -p "$INSTALL_ROOT" "$BIN_DIR"

RESOLVED_VERSION="$(
  npm list --global "$PACKAGE" --depth=0 --json 2>/dev/null |
    node -e '
      let s = "";
      process.stdin.on("data", d => s += d);
      process.stdin.on("end", () => {
        try {
          const j = JSON.parse(s);
          const name = process.argv[1];
          process.stdout.write(j.dependencies?.[name]?.version || "");
        } catch {}
      });
    ' "$PACKAGE"
)"
if [ -z "$RESOLVED_VERSION" ]; then
  RESOLVED_VERSION="unknown"
fi

if [ -n "$APP_SELECTOR" ]; then
  COMMAND_NAME="$APP_BIN"
else
  COMMAND_NAME="agentsam"
fi
EXECUTABLE="$(command -v "$COMMAND_NAME" || true)"
if [ -z "$EXECUTABLE" ]; then
  EXECUTABLE="$COMMAND_NAME"
fi

cat > "$INSTALL_ROOT/install-receipt.json" <<EOF
{
  "schema": "agentsam.install.v2",
  "receipt_schema": "agentsam.install.v2",
  "installed_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "distribution": "$MODE",
  "package": "$PACKAGE",
  "requested": "$REQUESTED",
  "requested_channel": $(if [ -z "$VERSION" ]; then printf '"%s"' "$CHANNEL"; else printf 'null'; fi),
  "requested_version": $(if [ -n "$VERSION" ]; then printf '"%s"' "$VERSION"; else printf 'null'; fi),
  "resolved_version": "$RESOLVED_VERSION",
  "os": "$OS",
  "arch": "$ARCH",
  "node": "$NODE_VERSION",
  "app_id": $(if [ -n "$APP_SELECTOR" ]; then printf '"%s"' "$APP_SELECTOR"; else printf 'null'; fi),
  "app": $(if [ -n "$APP_SELECTOR" ]; then printf '"%s"' "$APP_SELECTOR"; else printf 'null'; fi),
  "executable": "$EXECUTABLE",
  "bin_dir": "$BIN_DIR",
  "standalone_ready": false,
  "checksum_contract": "sha256sums-future"
}
EOF

echo
echo "✓ AgentSam installed"
printf '  package     %s@%s\n' "$PACKAGE" "$RESOLVED_VERSION"
printf '  executable  %s\n' "$EXECUTABLE"
printf '  config      %s\n' "$INSTALL_ROOT"
printf '  receipt     %s/install-receipt.json\n' "$INSTALL_ROOT"
echo
echo "Run:"
echo
if [ -n "$APP_SELECTOR" ]; then
  printf '  %s\n' "$APP_BIN"
else
  echo "  agentsam"
fi
echo
