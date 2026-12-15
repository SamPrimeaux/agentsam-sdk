# AgentSam hook protocol

The canonical hook vocabulary, TypeScript contracts and versioned JSON Schemas are owned by `@inneranimalmedia/agentsam-contracts` (`src/hooks.ts` and `schemas/`). The files in this directory are stable public protocol mirrors and must remain byte-for-byte equivalent to the package-owned schemas.

`@inneranimalmedia/agentsam-hooks` implements lifecycle dispatch, callback composition, command/HTTP adapters, storage adapters and execution mechanics. It consumes the contract package; it does not define a competing hook vocabulary or schema authority.

The protocol distinguishes two related concepts:

- `AgentHookDefinition` and `AgentHookExecutionReceipt` describe domain-event subscriptions and their normalized executions.
- `AgentHookRuntimeEnvelope` and `AgentHookRuntimeReceipt` describe the callback runtime envelope and its per-callback evidence.

The trusted host supplies account identity, authorization, secrets, persistence and product-specific event dispatch. A hook response never grants authority by itself.
