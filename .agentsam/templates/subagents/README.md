# AgentSam subagent profile templates

The current Local Studio implementation stores subagent profiles in the account-owned `agentsam_subagent_profile` table and manages them through **Settings → Agents**. The SDK does not currently discover or execute profile files from `.agentsam/subagents/`.

`profile.json.template` matches the current Settings API creation payload. It is an authoring/import starting point, not an auto-loaded manifest. Until a file importer exists, create the profile through Settings → Agents and transfer the fields from this template.

## Current profile fields

| Field | Purpose |
|---|---|
| `name`, `slug`, `description` | Profile identity and summary |
| `instructions` | Role-specific Markdown instructions |
| `modelId` | Optional model override; leave blank for host default behavior |
| `allowedTools` | Tool-name globs; start empty and add only what the role needs |
| `reasoningEffort` | `auto`, `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, or `extra_high` |
| `sandboxMode` | `read-only` or `workspace-write` |
| `maxConcurrentThreads` | Integer from 1 to 12 |
| `runInBackground` | Whether the profile may run in the background |
| `active` | Optional; set `false` in a draft payload to create it inactive |

The current creation API does not accept a profile ID, workspace ID, max-spawn-depth setting, or tool-profile key in this payload. Those are managed by the host/database where supported.

## Design guidance

- Give each profile one clear role and a bounded deliverable.
- Keep instructions focused on how to perform the delegated task and what evidence to return.
- Do not duplicate the parent agent's entire project instructions.
- Skills may be used as relevant expertise; they must not secretly grant permissions or introduce approval gates.
- Actual permissions come from the profile's allowed tools, sandbox, host identity, and authorization controls—not from claims in the instructions.
- Prefer read-only access for reviewers and researchers. Grant workspace write only when the delegated task requires it.
- Never put provider credentials, access tokens, or private user data in profile instructions.
