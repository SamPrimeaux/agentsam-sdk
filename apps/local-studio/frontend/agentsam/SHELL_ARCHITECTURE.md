# AgentSam shell ownership

AgentSamShell.tsx is the Local Studio application composition root. It owns the
shared provider boundary and places the current route and workspace surfaces into
one application frame. It is not the implementation owner for every subsystem
that happens to be visible inside that frame.

## Current ownership

| Concern | Owner | Contract |
| --- | --- | --- |
| Root mounting and route selection | src/routes/__root.tsx | Mount the same shell for Studio application routes |
| Application frame and composition | AgentSamShell.tsx | Providers, route outlet, conditional workspace surfaces, global overlays |
| Navigation projection | use-studio-navigation.tsx | Authenticated navigation fetch, refresh events, deduplication, installed-app filtering and icon adaptation |
| Account identity and profile | use-shell-account.ts | Hosted account resolution, account app catalog refresh, profile/avatar reads and sign-out bridge |
| Appearance | use-shell-appearance.ts | Cache-first paint, theme-registry reconciliation, account cache and embedded-home token projection |
| Side Stage layout | use-shell-side-stage-layout.tsx | Width persistence, compact-mode rules, split resizing and focus behavior |
| Runtime integration | use-shell-runtime-bridges.ts | Navigation/identity/keyboard/offline events and the workspace navigation projection |
| Chat experience | AgentSamPage.tsx | Conversation rendering and the canonical shared composer |
| Code experience | CodeWorkspace.tsx | IDE workspace surface |
| Contextual work surfaces | SideStage | Browser, files, artifacts, creative surfaces, previews, terminal and other tabs |
| Navigation UI | @inneranimalmedia/agentsam-nav | Reusable navigation rendering and responsive behavior |

## Dependency rules

1. AgentSamShell composes domain hooks and surface components; it should not
   duplicate their fetching, persistence, or layout state.
2. agentsam-nav stays product-agnostic. Local Studio supplies its navigation
   projection and account/app actions through adapters.
3. Chat, Code, PrimeTech/Canvas and Side Stage remain separate surfaces hosted
   by the same application frame. They do not create replacement shells.
4. The route tree remains canonical. This refactor does not add, remove, or
   rename routes.
5. Cross-surface communication must use a named typed bridge or shared store
   contract. Avoid adding new ad-hoc globals or duplicate state.
6. Mobile behavior remains governed by the existing compact navigation and
   workspace rules; the desktop Side Stage is not mounted as a mobile feature.

## Deliberately not extracted yet

The shell still coordinates some product-level workflows that need a separate
domain pass: project/chat history loading, workflow-to-chat handoff, CMS site
selection, browser-tab handoff, companion activation/status, and desktop startup.
Those are not moved into generic utilities merely to reduce line count. Each
needs a clear owning domain and an acceptance test before it is extracted.
