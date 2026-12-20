# Founder review (phase 2, do not implement yet): command organization

Recorded 2026-12-20 during CLI repair. No command names/routing changed in
the repair PR. For Sam's acceptance review after execution/selection/rendering
are proven in the installed CLI.

## Observations

- ~70 top-level commands in `src/cli.js` dispatch + slash commands in shell;
  several verbs exist in both (`models`, `providers`, `whoami`, `rc`,
  `connections`, `credentials`) with overlapping but not identical options.
- Aliases are ad hoc (`cf`/`cloudflare`, `gcp`/`gcloud`/`google-cloud`,
  `apikey`/`api-keys`, `cheatsheet`/`cheat-sheet`, `workflow`/`workflows`).
- Global flags were re-parsed per command; now defined once pre-command
  (`src/cli/global-flags.js`), but post-command flags still vary per command.
- `src/errors/diagnostic.js` + `contract.js` classifiers duplicate the
  canonical `@inneranimalmedia/agentsam-errors` vocabulary (public exports in
  `src/index.js`); consolidation needs a deprecation path.
- Session UUID is local-only (`asess_<uuid>`); hosted DB alignment needs the
  server contract in `docs/cli-interaction-rendering-2026-12-20.md`.

## Recommendations (awaiting Sam)

1. Group top-level help by job (Run / Account / Models / Deploy / Inspect)
   without renaming commands; aliases documented, not multiplied.
2. One grammar: `agentsam <noun> <verb> [flags]` for new commands; existing
   verbs grandfathered.
3. Slash commands mirror top-level names 1:1 where both exist.
4. Deprecate duplicate error classifiers behind canonical vocabulary.
5. Decide companion selection UX (settings picker vs env/prefs only).
