# @inneranimalmedia/agentsam-work

Portable AgentSam Work contracts and React product surfaces for projects, tickets, mail, calendars, artifacts, and related host-driven work data. The package does not own a second persistence layer; host applications supply `WorkHost`.

## Exports

- `@inneranimalmedia/agentsam-work` — combined public API
- `@inneranimalmedia/agentsam-work/contracts` — host-neutral types and tokens
- `@inneranimalmedia/agentsam-work/client` — HTTP host adapter
- `@inneranimalmedia/agentsam-work/frontend` — React product surface
- `@inneranimalmedia/agentsam-work/theme.css` — theme token styles

## Host shell integration

WorkProduct supports two presentation modes:

- standalone (default): Work owns its own navigation shell for direct mounting.
- embedded: the host application owns global navigation/topbar and Work renders only the selected product surface.

Use presentation="embedded" when mounting Work inside an existing application shell. Use the exported --agentsam-work-* CSS variables to map Work into the host design system. Embedded mode intentionally does not render a second sidebar, topbar, right rail, mobile nav, or drawer.

## Workflow library surface

`@inneranimalmedia/agentsam-work/frontend` exports `WorkflowsSurface`. It is a
host-mounted library view, not a route or workflow API. The host supplies the
versioned workflow summaries and optional `onCreate`, `onOpen`, `onRun`, and
`onRetry` callbacks. Missing capabilities stay hidden; empty, loading and error
states are driven by the supplied data.

The editor itself is `WorkflowStudio` from
`@inneranimalmedia/agentsam-workbench/workflows`. A host opens that component in
its existing workspace/Side Stage and supplies its authoritative graph and
explicit host operations. Neither package creates a new workflow registry,
database table, endpoint, queue, or route.


## Local project curation preview

The package includes a localhost-only preview for refining the existing Projects catalog and project workspace. It renders the same `WorkProduct`, `ProjectsSurface`, `ProjectDetailSurface`, and editors used by the host application, in embedded mode so it does not invent a second AgentSam navigation shell.

From the repository root:

```sh
npm --prefix packages/agentsam-work run preview
```

Open `http://127.0.0.1:4179`.

The preview uses the existing Local Studio Worker at `127.0.0.1:8787` for two authenticated, read-only requests:

- `GET /api/work/snapshot?surface=projects` — seeds the browser-local preview with the account's real project and ticket records.
- `GET /api/studio/themes` — loads the active account theme from `cms_themes` through the shared workbench appearance projector.

The Worker is the existing Local Studio `dev:cf-preview` configuration, whose D1 binding targets the existing `inneranimalmedia-business` database. It runs locally on `127.0.0.1:8787`; it is not deployed. Open the preview from the same `127.0.0.1` host used by your Local Studio sign-in so the browser session cookie can be forwarded. If the Local Studio frontend is already running on `127.0.0.1:8080`, sign in there and then reload `http://127.0.0.1:4179`. The preview then hydrates the account's real projects/tickets and active `cms_themes` record. If no local session is available, it falls back to its sample seed and shared system theme.

**All project and ticket create, edit, archive, and delete actions stay in this browser's `localStorage`.** The preview server only proxies the two GET routes above; it rejects other API paths and all non-GET requests. It never sends project or ticket mutations to D1.

Build the local static assets without starting the server:

```sh
npm --prefix packages/agentsam-work run preview:build
```

The output is written to `packages/agentsam-work/preview-dist/`. The static output alone does not include the localhost API proxy and is not intended to be deployed as a second hosted application.
