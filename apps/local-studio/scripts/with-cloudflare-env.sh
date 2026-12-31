#!/usr/bin/env bash
# Compatibility shim: credentials come from the process environment or Wrangler OAuth.
# No repository credential file is read or sourced.
set -euo pipefail
if [[ $# -eq 0 ]]; then
  echo "Cloudflare deployment uses process environment / Wrangler auth."
  # Print variable names only. Do not read or print credential values.
  node -e 'for(const k of Object.keys(process.env).sort())if(/^(CLOUDFLARE_|IAM_|WORKMODE_|D1_|UI_WORKER|PRODUCT_HOST|ZONE_NAME|OLLAMA_)/.test(k))console.log(k+"=***")'
  exit 0
fi
exec "$@"
