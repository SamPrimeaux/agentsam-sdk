# Local Studio build and bundle policy

## Runtime installation is not a build input

`packages/agentsam-desktop-shell/manifests/local-studio.json` declares the small, fixed set of first-party bootstrap apps that Local Studio must serve from its static asset tree. This is not a list of account installations.

- `included_apps` are release-owned bootstrap experiences and are built into the host asset tree.
- Account-installed apps are resolved through the app installation/runtime registry.
- Plugins are installed and authorized through the plugin system; they are not copied into the Local Studio bundle.
- Do not enumerate account app/plugin installations during a host build.

## Dependency installation

`npm ci` remains the clean, lockfile-authoritative install for CI and explicit clean builds. Local source builds may reuse an existing `node_modules` tree only when its npm hidden lockfile, package lock, package manifests, `.npmrc`, Node/npm versions, OS and architecture all match the saved install fingerprint.

- Local reuse: `npm run cf:build:source`
- Force clean: `npm run cf:build:source:clean`
- CI: clean installs are automatic when `CI=true`

The reusable marker is stored inside `node_modules/.agentsam-install.json`; it is disposable and never committed. npm's shared cache is enabled in CI, and installs prefer cached packages before fetching from the registry.

## Embedded app builds

The normal Local Studio build runs `build-included-apps.mjs --changed`. It rebuilds an app only when its source, declared local workspace dependencies, manifest-declared build inputs, lockfile, build command or output is stale/missing.

- `--changed`: build missing or changed bootstrap bundles; normal path.
- `--only <app-id>`: force-build one app and its owned build modules.
- `--all`: explicitly force a full bootstrap release rebuild.
- `--stage`: copy the existing bootstrap outputs into the host's final public output after the host build.

The persistent local cache is `.cache/included-apps.json`; generated app bundles remain under `frontend/public/<stage>`. CI restores both before building. App manifests may declare additional repository-relative `embed.build.inputs` when a build consumes source outside its own package dependency graph.

## Vite warning policy

Do not hide warnings by globally increasing chunk limits, shimming Node built-ins, or suppressing the reporter. Fix incorrect module boundaries and make intentional heavy features lazy.

Addressed in this change:

- Route helpers and tests moved out of TanStack's `routes/` discovery tree.
- Ecommerce host-owned classic scripts and CSS are injected after Vite has built the SPA; the release assembler verifies those files exist.
- Browser auth state is a lower-level shared module, removing the client/identity dynamic-import cycle.
- MovieMode's motion helpers are imported statically because the creative renderer already imports them statically; the 3D world scene is lazy-loaded.
- Design Canvas and its empty-canvas entry stage are lazy-loaded from the workbench.
- SamSketch keeps Three.js core static and loads GLTF export code only when export/import conversion is requested.
- The shared Vite config does not force Rolldown code splitting, avoiding a conflict with Nitro's inline server output; client feature boundaries use dynamic imports.

Large editor, rendering and simulation assets may still produce chunk-size advisories. They must remain behind their owning feature/app boundary and should not become eager Local Studio shell dependencies. The CAD simulation runtime still emits a browser-externalization warning for a Node built-in; it is deliberately not suppressed or replaced with a browser shim until its loader compatibility can be verified in a real browser build and smoke test.

## Production deploy requests

Cloudflare Workers Builds is the build owner. GitHub Actions' explicit production release job POSTs the branch-scoped hook from the Actions secret `CLOUDFLARE_DEPLOY_HOOK_URL` after verifying the requested SHA is current main. It does not build the same source again, need an account API token, or print the hook URL. Cloudflare must be configured to run `npm run cf:build:source` and `node scripts/deploy-cloudflare.mjs` from `apps/local-studio`. The job verifies the served revision and deployment ID via the production host from the APP manifest. A hook response is only a build request, not proof of delivery. Ordinary pushes are handled by the configured Cloudflare Git integration; explicit release requests are separate.
