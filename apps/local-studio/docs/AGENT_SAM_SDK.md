# AgentSam SDK in this repo

Use the current versioned AgentSam SDK and the source checkout for application development.

## Commands that matter here

| Command | Use |
|---|---|
| `npx agentsam` | CLI entry |
| `npm run dockerize:write` | Generate `.agentsam/docker/<hash>/` for wrangler_dev — no Docker run |
| `npm run dockerize` | Generate + build + run local container |
| `npm run cf:deploy` | Deploy the existing Worker using authorized Wrangler credentials and an already provisioned Vault key |

`src/commands/dockerize.js` is the CLI for `agentsam dockerize`. App type `wrangler_dev` matches this product (Vite UI + vault Worker). Files land under `.agentsam/docker/<hash>/`, not the repo root.

## Deployment credentials

Use Wrangler OAuth for local administration or explicitly scoped process credentials for CI. The repository does not load a Cloudflare credential file. Worker secrets are managed by the existing authorized secret store. The compatibility `cf:env` command reports variable names only. Provision missing vault keys as a separate explicit operation; normal deployments only verify that the key exists.
