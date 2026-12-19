# AgentSam platform-specific engineering reference

Apply only to AgentSam-owned work. Read current repository AGENTSAM.md and relevant subsystem rules, SDK orientation, repository recon and progression guard; these are primary authorities. This reference summarizes responsibilities, not runtime access.

- SamOS owns substantive operational semantics in host user space. Runtime-protocol owns runtime selection, dispatch, adapters and lifecycle. Do not duplicate either or describe SamOS as the host kernel. Keep native algorithms behind stable bindings or typed service protocols.
- Deterministic machinery owns authority, resource identity, state transitions, actual receipts and enforcement. Models reason over evidence; never infer account from workspace/user IDs or fall back to owner resources.
- Keep plans/GOAP and workflows independent. A workflow may use planning without forcing plans to depend on workflows. Preserve canonical runner, session and persistence ownership.
- For local, remote, sandbox and hosted execution verify installed adapter, explicit connection/account, allowed operation, execution ID, process/effect/result, output, cleanup and limits. A successful request or registration is not proof an operation ran.
- Do not embed account IDs, credentials, environment assumptions or policies in reusable specialties. Never alter permissions, production data, credential rotation or billing without required authority.
- Use Git and Merkle evidence, exact revisions and existing delivery/release gates; distinguish local proof, hosted integration and real acceptance. Explicitly label unimplemented ACP features and context/budget enforcement.
