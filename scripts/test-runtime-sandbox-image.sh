#!/usr/bin/env bash
# Exercise the packaged non-root daemon, not a toolchain/build-stage image.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
rev=$(git rev-parse "${1:-HEAD}^{commit}")
ctx=$(mktemp -d)
container_id=""
cleanup() {
  if [[ -n "$container_id" ]]; then docker rm -f "$container_id" >/dev/null || true; fi
  rm -rf "$ctx"
}
trap cleanup EXIT
git archive "$rev" apps/agentsam-go-worker/runtime apps/agentsam-go-worker/Dockerfile.sandbox apps/agentsam-go-worker/package.json |
  tar -xf - -C "$ctx"
tag="agentsam-sandbox-proof:${rev:0:12}"
docker build --tag "$tag" --file "$ctx/apps/agentsam-go-worker/Dockerfile.sandbox" "$ctx/apps/agentsam-go-worker"
container_id=$(docker run -d -p 127.0.0.1::18765 "$tag")
url="http://$(docker port "$container_id" 18765/tcp)"
for i in $(seq 1 30); do
  if curl -fsS "$url/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "$url/health" | node -e 'const x=JSON.parse(require("fs").readFileSync(0)); if(x.language!=="go") process.exit(1)'
curl -fsS "$url/v1/capabilities" | node -e 'const x=JSON.parse(require("fs").readFileSync(0)).capabilities; if(!x.git||!x.operations.includes("git.command.status")) process.exit(1)'
docker exec "$container_id" git -C /workspace init -b main
token=$(docker exec "$container_id" cat /state/agentsamd.token)
curl -fsS "$url/v1/runtime/invoke" -H "X-Agentsamd-Token: $token" -H 'content-type: application/json' \
  --data '{"operation":"git.command.status","input":{"cwd":"/workspace","args":["--short"]}}' |
  node -e 'const x=JSON.parse(require("fs").readFileSync(0)); if(!x.ok||x.result.exitCode!==0) process.exit(1); console.log("packaged Git daemon:",x.operation,"exit",x.result.exitCode)'
