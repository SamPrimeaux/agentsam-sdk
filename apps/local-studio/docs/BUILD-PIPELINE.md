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

The workbench's heavy feature surfaces have one deferred entry in `frontend/src/components/workbench/deferred-surfaces.tsx`. Both standalone routes and embedded panes use those same entries; do not statically import their implementation modules elsewhere. Settings retains its existing client-only, timeout/retry behavior in `frontend/src/components/settings/DeferredLocalStudioSettingsPage.tsx`, shared by all routes and Side Stage. The regression test `scripts/vite-warning-regressions.test.mjs` scans runtime imports for these boundaries, rather than treating a dynamic import as proof that it splits a chunk.

The pinned Nitro beta may emit the legacy `inlineDynamicImports: false` alongside Rolldown's explicit `codeSplitting` output setting. Normalize only that redundant false option in Nitro's own build hook; never change the intended server chunking mode or hide warning messages.

For release evidence, use Vite's `--manifest` for both client builds and traverse static imports from each entry. Files/IDE, terminal, browser, Code, Canvas, Database, Settings and CMS code editor must remain outside that startup closure. A separate on-demand feature may still have a large, justified chunk; do not confuse this with entry payload. Compare the raw and compressed startup closure against the previous revision.

Large editor, rendering and simulation assets may still produce chunk-size advisories. They must remain behind their owning feature/app boundary and should not become eager Local Studio shell dependencies. The CAD simulation runtime still emits a browser-externalization warning for a Node built-in; it is deliberately not suppressed or replaced with a browser shim until its loader compatibility can be verified in a real browser build and smoke test.

## Production deploy requests

Cloudflare Workers Builds is the build owner. GitHub Actions' explicit production release job POSTs the branch-scoped hook from the Actions secret `CLOUDFLARE_DEPLOY_HOOK_URL` after verifying the requested SHA is current main. It does not build the same source again, need an account API token, or print the hook URL. Cloudflare must be configured to run `npm run cf:build:source` and `node scripts/deploy-cloudflare.mjs` from `apps/local-studio`. The job verifies the served revision and deployment ID via the production host from the APP manifest. A hook response is only a build request, not proof of delivery. Ordinary pushes are handled by the configured Cloudflare Git integration; explicit release requests are separate.

## Two things that stop a production build

- `apps/ecommerce-cms-agentsam/npm-shrinkwrap.json` overrides `package-lock.json`. After changing that app's dependencies, regenerate the shrinkwrap or `npm ci` fails.
- `deploy-cloudflare.mjs` refuses to upload if `main` moved during the build. If the newer commit did not start its own build, nothing ships until another one runs.
