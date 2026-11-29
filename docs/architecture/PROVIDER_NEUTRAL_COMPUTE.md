# Provider-neutral Compute

## Contract

`agentsam compute` is the provider-neutral inventory and placement surface for execution resources. It is not a Google Cloud alias, a Docker wrapper, or a second runtime registry.

The existing `agentsam.runtime.v1` protocol and physical `terminal_*` authority remain the source of truth:

- `provider` identifies who supplies the infrastructure.
- `substrate` identifies what the resource is.
- `provider_product` identifies the provider product.
- `lifecycle` describes persistence and scale behavior.
- `runtime_adapter` identifies the implementation that speaks the runtime protocol.
- `transport` describes how AgentSam reaches that adapter.
- `capabilities` are discovered facts, not inferred from provider names.

A legacy machine `kind` may be used to recover its substrate. It must never imply that every VM is Google Cloud or every sandbox is Cloudflare.

## Local is a placement, not a product

The `local` provider includes more than containers. A native host running `agentsamd` is a first-class local runtime and does not require Docker.

Docker Engine is an optional local or remote container adapter. It is eligible only after its selected context is verified. It must not replace the native host as the default local target.

Other local VMs and container products can register independently through `terminal_instances` and `terminal_connections`. They are selected by their actual provider, substrate, adapter, transport and verified capabilities—not by a hard-coded assumption that local means Docker.

## Provider-specific ownership

Provider-specific commands keep provider-specific authentication and inventory:

- `agentsam google-cloud`: Google OAuth/gcloud, projects, Compute Engine, IAM and billing.
- `agentsam cloudflare`: Cloudflare account, Workers, Containers and Sandbox.
- `agentsam dockerize`: Docker image generation and build/deploy workflows.
- `agentsam runtime`: local `agentsamd` lifecycle.
- `agentsam terminal`: machine identity and enrollment.
- `agentsam compute`: inventory and capability-based placement across registered runtimes.

Google Cloud Run is a Google Cloud product. It must not be grouped into the Cloudflare Containers profile.

## CLI surface

```bash
agentsam compute list
agentsam compute list --provider local --substrate host
agentsam compute inspect <runtime-id>
agentsam compute select --capability exec,filesystem
agentsam compute select --capability docker --product docker
agentsam compute plan --profile my_computer
agentsam compute providers

agentsam google-cloud compute instances list
```

`compute list` reports the native local host, a verified Docker context when available, and active account-registered terminal runtimes. Provider registry failures do not hide the local host. An offline or incomplete runtime is visible but is not selectable.

`compute select` uses the same capability matcher exported by ACP. With no explicit preference it favors a native host/workstation, then a VM, then a container or sandbox. Explicit capability or provider requirements override that default. A Docker-specific request can select Docker; an ordinary local execution request does not require it.

The CLI does not claim generic provisioning or command execution where a provider adapter has not implemented those operations. Setup planning remains a plan until the corresponding provider action has actually executed and produced a receipt.

## ACP integration

`createTerminalRuntimeRegistry()` reads the authenticated `/api/terminal/instances` and `/api/terminal/connections` endpoints and normalizes their active connection pairs into `agentsam.runtime.v1` candidates. `createTerminalRuntimeSelector()` exposes that registry to ACP. A production handler can bind it directly:

```js
import {
  createAgentRunJobHandler,
  createTerminalRuntimeRegistry,
} from '@inneranimalmedia/agentsam-sdk/acp';

const handleAgentRun = createAgentRunJobHandler({
  execute: runAgent,
  runtimeRegistry: createTerminalRuntimeRegistry(),
});
```

The handler selects a registered runtime before execution and always requires the `exec` capability.

The registry is account-scoped through the existing account authority. No parallel `runtime_*` tables, duplicate provider inventory, or new daemon are introduced.

## Acceptance

- Native `agentsamd` host works with Docker absent.
- Docker appears only when its CLI is installed; it becomes selectable only after its active context passes `docker info`.
- A local VM remains `provider=local, substrate=vm`; a VM is not automatically Google Cloud.
- Cloudflare Sandbox and Cloudflare Containers remain separate products/adapters.
- GCP VMs remain `provider=google_cloud`; Cloud Run is never mislabeled Cloudflare.
- ACP selection reads the authenticated terminal registry and fails closed when no runtime satisfies the required capabilities.
- Local Studio and CLI use the same `agentsam.runtime.v1` semantics.
- Existing ExecOS connections remain valid; this work does not retire or replace ExecOS.
