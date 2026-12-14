# Agent Sam SDK — terminal experience

`agentsam` is the product entrypoint. Users do not choose a renderer or need to know whether a screen is implemented with ANSI, Clack, or another terminal library.

## Product entrypoint

```bash
agentsam
```

On first use in a project, Agent Sam asks whether the directory is trusted before project-local instructions, hooks, or execution policy can load. The setup flow then uses keyboard-driven selectors for runtime and model policy.

Model policy is explicit and is governed by the normative model-selection SSOT contract in `protocol/models/README.md`:

1. **Provider** — the explicit provider lane selected by the user.
2. **Model** — the exact provider-verified model; provider-level pseudo-models such as `automatic` or `default` are not substitutes for exact selection.
3. **Reasoning level** — one of the reasoning efforts declared by that model.
4. **Processing** — Standard, Fast, Flex, or another tier only when that model declares it.

`/models`, `agentsam models`, exact `-m <model_id>` selection, runtime execution, and usage receipts must all resolve through that same inventory/selection authority. AgentSam may curate and rank a useful first page, but provider availability, capabilities, limits, and pricing retain provider-authoritative provenance.

For models with materially different pricing by reasoning, service tier, or context size, these controls are user-visible policy. They are not hidden prompt hints.

After setup, bare text is an Agent Sam request. Slash commands control the runtime.

```text
sam ~/project > Find why OAuth callback state is failing

  Model request
  model       <selected-provider>:<selected-model>
  reasoning   high
  processing  default
  context     ~18,240 input tokens
  max call    $... conservative ceiling

  Send this request?  Yes / No
```

The model preflight is shown before the first paid request in a session, and again if a later request raises the previously approved conservative cost ceiling. Current active context remains distinct from cumulative session usage.

## Command picker

Typing `/` opens the scrollable command picker in an interactive terminal. The picker is generated from the implemented command catalog; commands should not be advertised before a handler exists.

Current controls include:

```text
/model       exact model + reasoning + processing selectors
/fast        request the model's Fast processing tier
/providers   configure and verify machine-local provider credentials
/connections live account / terminal / Worker / Cloudflare connection evidence
/status      account / models / machine / deployment health
/context     context economics and current active-context information
/db          local SQLite + authorized account-connected Cloudflare D1
/settings    project/runtime/terminal/model preferences
/reasoning   change the selected model's reasoning effort
/flex        request Flex processing when supported
/standard    return to Standard processing
/models      safe credential/provider/model inventory
/whoami      authenticated account identity + safe credential status
/session     current cumulative token/cost/resume receipt
/cf          bounded Cloudflare/Workers operations
/tunnel      Cloudflare Tunnel picker backed by Wrangler
/pwd         working directory
/cd          change working directory
/git         Git operations
/diff        Git diff
/agent       local Agent Sam dev-server request
/logs        local execution events
/deploy      intentional deployment flow
/clear       clear the terminal
/help        show commands
/exit        save/pause the session and return to the host terminal
```

Provider-brand commands such as `/claude` or `/codex` are not the generic shell contract. Model execution stays behind Agent Sam.

## Credentials and identity

A user should not need to manually `source` and `unset` provider keys for every Agent Sam command.

Agent Sam resolves credentials in this order:

1. an explicitly supplied credential where a command contract permits one;
2. the current process environment;
3. the user's secure Agent Sam provider files under `~/.agentsam/env.d/`.

Account-vault credentials are a separate, account-owned source. When the CLI has a scoped AgentSam API key, agentsam models requests the sanitized account inventory from the AgentSam SDK Worker. The Worker resolves encrypted user_secrets and account model-visibility preferences; provider secret values are never returned to the CLI. The account-vault inventory is displayed separately from machine-local credentials. Use agentsam models --local-only to skip the account request.

Provider files are machine-local and must not be group/world-readable on POSIX systems. Agent Sam parses the expected variable from the file rather than evaluating the file as shell code.

`agentsam models` uses the credential internally for safe provider discovery but never returns the secret. Its public status reports only safe facts such as provider, configured state, source class, and provider-verified model availability.

Account login state is also machine-local rather than repository state. A successful browser authentication may persist the `sdk_` bearer under `~/.agentsam/auth/session.json` with restrictive permissions. `agentsam whoami`, deploy, and context detection can reuse that validated session. Cloudflare Tunnel management uses Wrangler's own authenticated Cloudflare identity rather than an AgentSam account bearer. Project `.agentsam/config.json` remains portable and must not become a second identity database.

```bash
agentsam whoami
agentsam whoami --json
```

`whoami` can show safe identity/account information and whether provider credentials are available. It never prints API-key or SDK-bearer values.

## MCP catalog discovery

The built-in catalog includes optional integration presets. Generic catalog discovery uses the caller's explicit `catalogUrl`; without it the SDK uses its local cached or bundled catalog and does not automatically contact a specific hosted MCP catalog. The exported `DEFAULT_SERVER_CATALOG_URL` remains a compatibility preset for callers who intentionally select it. The built-in IAM OAuth connection is integration-specific; broader provider-neutral OAuth selection is still being implemented.

## Database sources

The database command distinguishes project-local SQLite from account-connected Cloudflare D1. D1 is a provider; MCP is a possible transport, not a requirement for all database providers. agentsam db sources combines project declarations with live databases available through the authenticated AgentSam MCP connection. agentsam db inspect <database> and agentsam db query <database> "SELECT ..." use the authorized MCP bridge for remote reads. Mutations use agentsam db write <database> "CREATE/INSERT/UPDATE/ALTER ..." or agentsam db delete <database> "DELETE FROM ..."; destructive DROP/TRUNCATE operations are not exposed through these commands.

Read access requires the selected resource's actual read authorization. Mutations require the provider grant, host/tool permission and applicable approval. The current CLI D1 bridge still uses the built-in InnerAnimalMedia MCP compatibility connection; for that integration only, `agentsam mcp connect inneranimalmedia --write` requests `iam:agent`. This is a current implementation limitation, not a generic SDK dependency contract. Inspect `agentsam mcp doctor <name> --json` for connection evidence. Do not use a broad account credential as a replacement for resource-specific permission. `init` and `migrate` remain project-local SQLite operations.

The knowledge index can select an account-connected D1 database with agentsam db select knowledge d1 <database>. Its D1 store then uses the same MCP connection and database UUID for reads and writes; it does not require Wrangler credentials or a project-local SQLite substitute. Indexing into that remote store requires effective write permission; the current compatibility connection additionally uses the `iam:agent` grant. A connected D1 database is not made local merely because the CLI is running on the user's machine.

## Runtime selection

Local, remote and sandbox are distinct execution lanes. Each resolves the account-selected runtime and its registered adapter, not a fixed machine or cloud vendor. Creating a specialist profile does not select or launch a container. Inspecting an agent-run tree does not spawn agents. See [terminal tools](tools/terminal-and-execution.md) and [agent tools](tools/agent-and-orchestration.md). An explicit runtime selection must fail rather than silently substitute another machine. This is the target contract; deployed host dispatch must be verified independently.

## Execution approval

Model reasoning does not itself authorize host execution.

Read-only/no-side-effect capabilities may execute under the current trusted runtime policy. A model-selected capability with declared side effects must pass a runtime-owned approval boundary before its handler is invoked.

```text
Agent Sam needs execution permission

  action  cloudflare.wrangler.native:whoami
  target  local runtime · ~/project
  effect  local_process
  input   {"command":"whoami"}

  secrets remain runtime-owned and are not included in the model-visible result.

? Allow cloudflare.wrangler.native:whoami?
  Allow once
  Always allow cloudflare.wrangler.native:whoami in this project
  Deny
```

Persistent approvals are exact-operation and exact-project grants. Approving `wrangler whoami` does not authorize another Wrangler operation or another repository.

Commands whose purpose is to disclose a credential, such as `wrangler auth token`, are not model-visible capabilities. Safe identity/authorization probes are preferred.

## Sessions and resume

Every interactive Agent Sam run receives a provider-neutral session identifier:

```text
asess_<uuid>
```

Provider response IDs live beneath the Agent Sam session and are not the public session identity. Session files are machine-local under `~/.agentsam/sessions/` and use restrictive permissions.

The session retains enough runtime state to continue a compatible provider conversation, including selected model policy, provider continuation reference, current usage snapshot, cumulative usage, accumulated catalog-calculated cost, last safe error receipt, cwd, and the last substantive user request/command used as the session title.

Housekeeping actions such as `/exit`, `/help`, and `/session` do not replace that human-readable title.

On Ctrl+C or normal exit, Agent Sam saves the session and prints a compact receipt:

```text
Token usage: total=21,463 input=21,244 (+ 60,544 cached) output=219 reasoning=...
Cost: $... · <selected-provider>:<selected-model> · <processing-tier>
Active context: ... tokens

To continue this session, run:
  agentsam resume asess_...

Or run:
  agentsam resume

and select:
  Run wrangler whoami
```

Provider-reported token usage is authoritative when available. Cached input is reported separately rather than added to normal input. Cost is calculated from Agent Sam's active model/pricing authority and is not presented as a provider invoice unless the provider supplied one.

Resume commands:

```bash
agentsam resume asess_...
agentsam resume              # scrollable recent-session picker in a TTY
agentsam resume --list
agentsam resume --json
```

Changing model, reasoning effort, or processing tier breaks provider-continuation compatibility for the next turn; Agent Sam starts a fresh provider continuation while retaining cumulative Agent Sam session accounting.

## Error presentation

Errors preserve machine identity instead of becoming generic prose. Where available the terminal should surface HTTP status, provider error type/code, request or Ray ID, retry metadata, requested/resolved service tier, and retry classification. Secrets and authorization headers are redacted before an error receipt enters model-visible output or a persisted session.

## One-shot commands

Normal commands remain deterministic and scriptable:

```bash
agentsam status
agentsam models
agentsam whoami --json
agentsam inspect --match oauth --view files --json
agentsam deploy
agentsam --help
```

`agentsam shell` remains an explicit/secondary way to enter the same shell. Bare `agentsam` is the normal interactive entrypoint.

For regression tests, a slash command can be dispatched without creating interactive-session clutter:

```bash
agentsam shell --command /help
```

## Internal UI engine

Presentation is implementation detail:

```text
Agent Sam lifecycle/state
        |
        +--> ANSI / picocolors       semantic color + cursor control
        +--> Clack prompts           arrow-key selects / confirms / text input
        +--> runtime activity        thinking/tool/context lifecycle
        +--> agentsamd Go daemon real process/filesystem boundary
```

SDK developers can preview rendering experiments from this repository, but those are design-lab commands rather than installed product vocabulary.

## Local project contract

`agentsam init` owns portable repository/project setup. User identity, provider secrets, session history, execution approvals, and provider continuation state are machine/account runtime state and must not be written into portable project configuration.

Local development does not require a cloud account. Cloud infrastructure is added intentionally. When Cloudflare Tunnel is selected, Agent Sam delegates discovery and lifecycle to Wrangler (`tunnel list`, `info`, `run`, `create`, and `quick-start`) instead of maintaining a parallel named-tunnel implementation.

## Design rule

A CLI operation must remain understandable in plain text and deterministic in CI/pipes. Interactive terminals may enhance state with color, cursor redraw, selectors, confirmation, progress, and animation. Presentation does not authorize tools, own credentials, or silently become model-routing authority. Runtime contracts do.
