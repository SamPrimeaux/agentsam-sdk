# AgentSam Workflow Lab

A local development workspace for building, inspecting, validating, and dry-running workflow graphs using the **existing** `@inneranimalmedia/agentsam-workbench` `WorkflowStudio` component.

This is a local developer tool, not a new production workflow dashboard or a replacement runtime.

## Start

From the SDK repository root:

```bash
npm --prefix apps/workflow-lab run dev
```

Then open <http://localhost:4190/>.

The `dev` script builds the existing Workbench package, bundles the Workflow Lab, and starts a loopback-only local server. To build without starting it:

```bash
npm --prefix apps/workflow-lab run build
npm --prefix apps/workflow-lab run doctor
npm --prefix apps/workflow-lab run preview
```

## What it does

- Mounts the actual shared `WorkflowStudio` editor from `packages/agentsam-workbench`.
- Includes useful sample workflow graphs for a content launch plan and incoming request triage.
- Lets you create, edit, validate, locally activate, save, import, and export workflow graph JSON.
- Persists local changes as files under `apps/workflow-lab/.local/workspaces/`.
- Provides an editable JSON test-input panel and a deterministic graph dry-run trace.
- Supports dark and light themes.

## Execution boundary

**Run is a graph dry-run, not AgentSam workflow execution.** It validates the graph and traces reachable nodes for UI and graph-development purposes. It does not execute agent prompts, invoke model providers, resolve or call capabilities/tools, send messages, create approvals, schedule work, or call the durable AgentSam workflow runtime. Branch edges are traversed for inspection; branch conditions are not evaluated.

The local Publish button only changes the saved local graph lifecycle to `active`, enabling the local dry-run button. It does not publish to an account, deploy a workflow, or change production state.

The server binds to `127.0.0.1` only. Sample workflows in `workspaces/` are checked-in fixtures; local edits are saved separately under `.local/`. Import/export uses the workflow graph JSON contract.

## Architecture

```text
Workflow Lab local shell
  ├── Workflow library + local file API
  ├── Test input + graph trace console
  └── @inneranimalmedia/agentsam-workbench/workflows
        └── WorkflowStudio (shared editor)
              ├── validateWorkflowGraph (shared structural checks)
              └── host adapter (local file persistence + dry-run only)
```

The app intentionally does not add a new database, workflow schema, production API, agent runtime, or separate editor implementation.
