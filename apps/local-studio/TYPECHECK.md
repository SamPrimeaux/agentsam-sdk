# Local Studio TypeScript checks

Run the authoritative Local Studio typecheck from the app root:

    npm --prefix apps/local-studio run typecheck

This invokes the frontend, backend, and shared AgentSam workspace checks. Each
workspace owns its own tsconfig.json because their source roots and JavaScript
checking policies differ.

The app-root tsconfig.json is an aggregate editor/diagnostic view. It inherits
the frontend module aliases and compiler settings, adds the app's backend server
and shared TypeScript sources, and excludes the retired frontend/src/routes/_app
route tree. That legacy route tree is not part of the generated TanStack route
tree and must not be pulled back into the active typecheck.

Do not copy path aliases into the app-root config. The frontend config remains
the source of truth for Vite/TypeScript module resolution.
