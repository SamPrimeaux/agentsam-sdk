# agentsam-sandbox-worker

Per-account Cloudflare Sandbox for AgentSam: a Durable Object
(`AgentSamSandbox`) that starts its own container from the `Dockerfile`
image, using `@cloudflare/sandbox` 1.0.3 for workspace files and the
Container API for exec and a tmux PTY terminal.

Local Studio is the account authority. It binds this Worker as `SANDBOX`
and signs a short-lived account assertion
(`x-agentsam-account-assertion`, HMAC-SHA256) on every request; this
Worker verifies it and derives the sandbox id from the account, so one
account can never address another account's sandbox. There is no public
route (`workers_dev: false`) and no credential ever enters the container.

Routes (all assertion-gated):

- `GET /health` — capability probe; never starts the container.
- `POST /exec` — `{command|argv, cwd?, env?, timeout_ms?}` under `/workspace`.
- `POST|GET /files` — write/read a file under `/workspace`.
- `GET /terminal?session=&cols=&rows=` — WebSocket PTY attached to a tmux
  session; detach keeps the shell, reconnect with the same session name
  re-attaches.

## Sam deploy (exact steps)

Prerequisites: Workers Paid plan (Containers requirement) and Docker
running locally for the image build, or deploy through Workers Builds.

```bash
cd apps/agentsam-sandbox-worker
npm install

# 1. Create the shared bridge secret (same value in both Workers).
#    Generate one: openssl rand -hex 32
npx wrangler secret put AGENTSAM_SANDBOX_BRIDGE_SECRET
cd ../local-studio/backend
npx wrangler secret put AGENTSAM_SANDBOX_BRIDGE_SECRET   # paste the same value
cd ../../agentsam-sandbox-worker

# 2. Deploy the sandbox Worker (builds + pushes the container image).
npx wrangler deploy

# 3. Deploy Local Studio so its SANDBOX service binding goes live
#    (the binding is already declared in backend/wrangler.jsonc).
```

Then in AgentSam → Machines & Runtimes → Cloudflare Sandbox, **Refresh
discovery** probes `/health`; exec/PTY show available only when that
probe succeeds. **Create sandbox** registers the account's sandbox, and
**Connect terminal** opens the PTY.

Manual smoke test (optional; needs `workers_dev` temporarily enabled or
`wrangler dev`):

```bash
AGENTSAM_SANDBOX_BRIDGE_SECRET=… npm run mint-assertion -- <account_id>
curl -H "x-agentsam-account-assertion: <assertion>" https://<worker>/health
```

## Notes

- The `sandbox-shim` copy in the Dockerfile is pinned to
  `docker.io/cloudflare/sandbox:1.0.3`, matching the npm package; bump
  both together or Files raises `SandboxProtocolError`.
- `SANDBOX_ENABLE_INTERNET=false` in `wrangler.jsonc` turns off sandbox
  egress (package installs and git remotes then fail inside the sandbox).
- Containers stop after 15 minutes idle; tmux sessions survive socket
  detaches, not container stops. `/workspace` is container-local disk.
