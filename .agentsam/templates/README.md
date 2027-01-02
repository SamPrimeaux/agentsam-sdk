# AgentSam project templates

These are editable starter files, not active runtime configuration. The SDK does not recursively load files from this templates directory.

## Templates

| Template | Intended destination | Runtime status |
|---|---|---|
| `AGENTSAM.md.template` | Repository-root `AGENTSAM.md` | Supported canonical instruction file |
| `AGENTS.md.template` | Repository-root `AGENTS.md` | Compatibility pointer; keep short |
| `CLAUDE.md.template` | Repository-root `CLAUDE.md` | Compatibility pointer; keep short |
| `rules/project-rules.md.template` | Repository-root `.agentsamrules` | Supported project-guidance file today |
| `rules/rule.md.template` | Future `.agentsam/rules/<id>.md` | Proposed scoped format; not loaded yet |
| `hooks.json.template` | `.agentsam/hooks.json` | Supported hook config; this template is intentionally inert |
| `../../templates/workflows/agent-trace-evaluation.json` | Account workflow draft via `agentsam workflows create --template agent-trace-evaluation` | Supported Canvas review graph; caller grades saved fixtures |
| `subagents/profile.json.template` | Local Studio Settings → Agents | Matches the current profile API payload; no local directory loader |

## Important distinctions

- `AGENTSAM.md` is the canonical, human-editable AgentSam instruction contract. Keep it stable and concise.
- `AGENTS.md` and `CLAUDE.md` should point to `AGENTSAM.md`; do not maintain three competing instruction documents.
- Today, the SDK compiles user-global `~/.agentsam/AGENTSAM.md`, repository `AGENTSAM.md`, and repository `.agentsamrules`. It does **not** scan `.agentsam/rules/`.
- `.agentsam/hooks.json` is a real, supported configuration file. The SDK also supports a root `agentsam.hooks.json`. Do not replace an existing working hook config with the empty starter unless you intend to remove its registrations.
- Subagent profiles are currently account-owned records in `agentsam_subagent_profile`, managed through Local Studio Settings → Agents. Files under a local `.agentsam/subagents/` directory are not automatically imported or executed.

## Suggested setup

1. Edit the existing root `AGENTSAM.md`; use its template only when starting another repository.
2. Use `rules/project-rules.md.template` as a starter for the currently supported root `.agentsamrules`.
3. Keep the existing `.agentsam/hooks.json` and validate it with `agentsam hooks validate`. The empty template is for a new project, not an upgrade migration.
4. Use the subagent profile template to author a profile, then create/manage it through Settings → Agents. A future importer can make the directory portable.

## Safety and ownership

These files provide authoring guidance. They do not grant credentials, permissions, tool access, approvals, or deployment authority. Those belong to the runtime's identity, policy, credential, and execution systems.

Never commit provider tokens, hook URLs containing credentials, passwords, private keys, or other secret values in templates.
