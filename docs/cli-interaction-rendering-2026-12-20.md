# CLI interaction + rendering repair — 2026-12-20 (Agent 3)

Static verification only: this branch was not run, built, or tested in the
repair environment. Sam verifies at runtime (commands below) and publishes.

## Root cause confirmed: model selection disagreement

- `src/commands/shell.js` `/model` called `configureCliPreferences(...)`,
  which only persisted `.agentsam/cli.json` preferences.
- Execution (`resolveModelForTurn` → `selectedModel(cwd, state)`) let
  `state.hookEffectiveConfig.model_key` override the saved preference. That
  config is frozen at `session_start` in `ensureShellHookExperience` from the
  old session row, so a mid-session `/model` change never reached dispatch.
- Footer/prompt status read the stale session row; `chooseReasoning`,
  `setServiceTier`, and compaction called `selectedModel(cwd)` without state,
  so UI, saved, effective, and dispatched models could all differ. Same for
  reasoning effort and service tier.

Fix: `applyModelSelection(state, preferences)` is the single sync path after
`/model`, `/settings`, `/reasoning`, `/fast|/flex|/standard`: updates
`hookEffectiveConfig`, persists the active session, clears provider
continuation + model inventory on model/provider change (no silent fallback
to another provider), and the footer/prompt now read effective config first.
Cancellation (`AGENTSAM_SETUP_CANCELLED`) leaves saved + effective unchanged
and says so. `selectedModel` now returns an explicit `override` record when
session policy differs from the saved preference — never display one model
and charge another silently.

## Terminal authority

No new TUI framework. Existing readline + prompt-box remains the controller;
`installPromptBox` gained `suspend()`/`resume()` (resume exactly once, no
redraw while suspended). `withSelectorInput(state, fn)` wraps `/model`,
`/models`, `/providers`, `/settings`, `/reasoning`, and the command picker:
selector owns input → prompt chrome suspends and clears → prompt resumes once.

## Visual identity

New shared module `src/ui/cli/terminal.js` (exported as
`@inneranimalmedia/agentsam-sdk/ui/cli/terminal` for RC/Agent 4): semantic
colors (heading light blue, command cyan/blue, muted gray descriptions,
success green, warning amber, failure red, active `◆`, subtle separators),
`🦍💎 AgentSam` identity, companion map (Geaux default; Meaux 🦝, Coder 🦊,
Architect 🦉, Engineer/Boudreaux 🦫, Py 🐍, Bella 🐕, Laissez 🦩, Bao 🐼)
resolved from explicit arg > `AGENTSAM_COMPANION` > `preferences.companion`
(new persisted field, no new DB) > Geaux. Boot/home header is centered;
home mark centering bug fixed (was centered on first row width, now widest
row). Activity spinner accepts `companion` for subagent animal prefix.
`NO_COLOR`/`FORCE_COLOR=0`/`TERM=dumb`/`--json` disable color.

## Update prompt + consent

Update check already existed (`src/cli/update-check.js`: npm registry
`/latest`, 6h cache in `~/.agentsam/update-check.json`, skip-until-version).
Selector now Codex-shaped: `💎 Update available X → Y`, `1. Update now
(runs npm install -g @inneranimalmedia/agentsam-sdk@latest)`, `2. Skip`,
`3. Skip until next version`, `enter continue · esc skip`. Source checkouts
still show the git-pull path instead of faking a global install. Consent
prompts use shared `consentOptions()` (Yes once / Always / No, y/always/n).

## Lazy loading + bootstrap errors

`src/cli.js` eagerly imported ~70 command modules (iMessage, CAD, GOAP,
Docker, Cloudflare, billing, workflows…). All are now `lazyCommand()`
dynamic imports; `--version`/`--help` also skip credential hydration.
A broken optional command fails only itself with
`AGENTSAM_COMMAND_LOAD_FAILED` through the canonical error renderer.
Candidate `6657dc2` verified statically: `src/commands/imessage.js` imports
`createDaemonClient, DaemonError, normalizeHandle` from
`@inneranimalmedia/agentsam-sdk/communications`; `package.json` exports
`./communications` → `packages/agentsam-communications/src/index.js`, which
re-exports all three. Installed-release proof is Sam's after publish:
`npm i -g @inneranimalmedia/agentsam-sdk@2.6.22 && agentsam imessage --help`.

## Canonical errors

`src/cli.js` `reportCliError` and shell dispatch now render every error via
`renderCliError(error, {json})` from `@inneranimalmedia/agentsam-errors`
(no hand-rolled envelope in touched paths). Audit: `src/errors/index.js`
re-exports the canonical package plus `diagnostic.js`/`contract.js`
classifiers (`classifyOpenAIError`, `classifyCloudflareFailure`,
`classifyOAuthFailure`) — these are provider adapters feeding diagnostics,
but they are a second classification vocabulary; consolidating them into the
errors package vocabulary is follow-up work, not done here to avoid breaking
`src/index.js` public exports. Errors package itself untouched → no bump.

## Instruction budget (30337 > 24000)

`compileAgentInstructions` (`src/lib/agent-instructions.js`) already dedupes
identical sources, sheds lower-precedence sources (global, then runtime;
project `.agentsamrules` never shed) under the default budget, and warn-mode
loads everything with a receipt. Agent turns pass `warn: true` with the
model's system budget (`src/context/resolve.js`,
`src/agent/responses-runner.js` unknown-window cap 32000), so a 30337>24000
hard failure comes from a caller passing explicit `maxChars: 24000` without
`warn`/`shed`, or an older installed build. Limits were not raised blindly.
Measure at runtime: the thrown error receipt lists per-source chars
(`global=… runtime=… project=…`); compare against
`wc -c ~/.agentsam/AGENTSAM.md AGENTSAM.md .agentsamrules`.

## Global flags

`src/cli/global-flags.js` defines them once: `-h/--help -v/--version
-q/--quiet --verbose --debug --json --no-color --profile --account
--connection --cwd --non-interactive -y/--yes --dry-run --timeout`.
Only pre-command flags are global (post-command flags stay the command's);
parsed globals are re-appended so existing command parsers still see them.
Conflicts rejected explicitly: `--quiet`+`--verbose`/`--debug`,
`--yes`+`--dry-run`; `--timeout` must be positive ms; `--cwd` chdirs or
fails. Note `-v` remains version (existing behavior), not verbose.

## whoami + session UUID

Shared header renderer `renderWhoamiHeader` in `terminal.js`:
`🦍💎 AgentSam · Account / Account … / Authority AgentSam API Key (or
session) / Credential … / Status Online` — only fields that exist are
printed; nothing is invented. Session identity today: local sessions are
`asess_<uuid>` (`src/lib/local-sessions.js`, `createLocalSessionId`),
persisted locally + project SQLite (`migrations/runtime/0002_project_sessions.sql`).
No client code was found registering that UUID with a hosted session table,
so DB alignment is **unproven/not wired**: contract needed server-side is
`POST /api/sdk/sessions {session_id, account_id, device_name, cwd, model_key}`
→ upsert + `GET` echo in whoami context. Do not claim alignment until that
endpoint exists and whoami round-trips it.

## Static before/after mocks (NOT screenshots)

Before:
```
  Agent Sam · whoami
  authenticated  yes
  authType       agentsam_api_key
        AgentSam (v2.6.21)        <- mark centered on row 1, drifts
```
After (static render):
```
  🦍💎 AgentSam · Account

  Account     info@inneranimals.com
  Authority   AgentSam API Key
  Credential  authenticated session
  Status      Online

  💎 Update available 2.6.21 → 2.6.22
  1. Update now (runs npm install -g @inneranimalmedia/agentsam-sdk@latest)
  2. Skip
  3. Skip until next version
  enter continue · esc skip

  ◆ /model   model · reasoning · processing
```

## Sam: capture real proof after updating

```bash
npm install -g @inneranimalmedia/agentsam-sdk@2.6.22
agentsam --version
agentsam            # boot: centered mark, update selector if newer exists
# in shell: /model -> pick a model -> ask "say ok" -> footer model == dispatched model
agentsam whoami
agentsam --json whoami
NO_COLOR=1 agentsam --help
```
Record with macOS screen recording / `asciinema rec` if available.

## Publish order

1. `@inneranimalmedia/agentsam-sdk@2.6.22` (only package bumped/touched).
`@inneranimalmedia/agentsam-errors` untouched (stays 2.6.19).
