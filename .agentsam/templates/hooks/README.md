# AgentSam hooks configuration

The SDK supports project hook configuration in either:

- `agentsam.hooks.json` at the project root, or
- `.agentsam/hooks.json`

The loader recognizes this file. The empty `hooks.json.template` is intentionally inert and matches the same schema produced by `agentsam hooks init`.

**Do not replace an existing configuration blindly.** The repository's current `.agentsam/hooks.json` already registers `session_start` and `session_end` handlers.

## Supported events

- `session_start`
- `session_end`
- `user_prompt_submitted`
- `user_prompt_transformed`
- `pre_model_use`
- `post_model_use`
- `pre_tool_use`
- `post_tool_use`
- `post_tool_use_failure`
- `error_occurred`
- `agent_stop`
- `subagent_start`
- `subagent_stop`
- `platform_event` (trusted hosts only)

## Supported adapters

### Command adapter

Allowed fields: `type`, `command`, `args`, `cwd`, `env`, `inherit_environment`, `timeout_ms`, and `max_output_bytes`.

Example (illustrative only; it does not run unless referenced by a hook):

```json
{
  "type": "command",
  "command": "node",
  "args": ["../scripts/agentsam-hook.mjs"],
  "cwd": ".",
  "timeout_ms": 15000,
  "inherit_environment": false
}
```

Configured command working directories are restricted to the hook configuration directory by default. The process working directory is relative to the config file; for a script in the repository-root `scripts/` directory, use `../scripts/...` in its arguments while keeping `cwd` set to `.`. Keep the working directory inside the permitted boundary.

### HTTP adapter

Allowed fields: `type`, `url`, `headers`, `timeout_ms`, and `max_response_bytes`.

Use environment references instead of storing secret values:

```json
{
  "type": "http",
  "url": "env:AGENTSAM_HOOK_URL",
  "headers": {
    "Authorization": "env:AGENTSAM_HOOK_AUTHORIZATION"
  },
  "timeout_ms": 10000,
  "max_response_bytes": 65536
}
```

The environment variables must exist in the process that loads the configuration. Never commit their values.

## Hook entries

Each event maps to one entry or an array of entries. Supported entry fields are:

- `id`: stable identifier
- `adapter`: key from the top-level `adapters` object
- `priority`: dispatch order (lower values run first)
- `timeout_ms`: per-hook timeout
- `failure_mode`: `open`, `closed`, or `error`
- `enabled`: set to `false` to disable an entry
- `match`: partial JSON match against the event input
- `metadata`: non-secret descriptive metadata

Example:

```json
{
  "schema": "agentsam.hooks.config.v1",
  "adapters": {
    "local-check": {
      "type": "command",
      "command": "node",
      "args": ["../scripts/agentsam-check.mjs"],
      "cwd": ".",
      "timeout_ms": 15000,
      "inherit_environment": false
    }
  },
  "hooks": {
    "post_tool_use": [
      {
        "id": "check-after-selected-tool",
        "adapter": "local-check",
        "priority": 100,
        "timeout_ms": 15000,
        "failure_mode": "open",
        "enabled": true,
        "match": {
          "tool_name": {
            "$in": ["file.write", "file.edit"]
          }
        },
        "metadata": {
          "purpose": "Run a lightweight check after selected file operations"
        }
      }
    ]
  }
}
```

The example is illustrative. Confirm the actual event payload and tool identifiers before using a matcher. A hook entry is active when enabled and registered; there is no separate draft/published state in this file format.

## Failure behavior

- `open`: a hook failure does not block the rest of dispatch.
- `closed`: a hook failure fails closed; appropriate only when the operation must not proceed without the hook.
- `error`: propagate the hook failure to the caller.

The default is `closed` for `pre_tool_use` and `pre_model_use`, and `open` for other events. Set the value explicitly when the behavior matters. Multi-step recovery, rollback, or quarantine belongs in the invoked workflow/operation; those are not `failure_mode` values.

Hooks should remain small lifecycle reactions. Use a workflow for multi-step orchestration. Use the policy/authorization layer for permissions and approvals.
