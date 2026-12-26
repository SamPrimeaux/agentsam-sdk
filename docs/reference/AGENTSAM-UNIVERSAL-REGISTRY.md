# Universal source and live registry

The universal registry is a projection of existing command, operation, runtime,
MCP, skill, script, rule, hook and workflow authorities. It is not a second
execution or authorization registry.

## Source inventory

```sh
npm run registry:universal:write
npm run verify:registry:universal
```

The generator uses the canonical SAM OS catalog without a host adapter, the
public AgentSam RC MCP manifest, root package scripts/binaries, the skill catalog,
the checked-in project rules and hook configuration, and validated workflow
definitions under `.agentsam/workflows/`. A workflow is a named, revisioned graph
with explicit dependencies; a script is not implicitly a workflow.

Tool descriptors distinguish source-registered SAM handlers, operations requiring
a host/runtime binding, public MCP names and canonical D1 keys. The legacy
`rc.terminal.run` compatibility wrapper routes to a lane-specific registry key,
not a duplicated D1 registration. Source-only declarations can be discoverable
without being published, installed, activated or authorized. Exact publication
receipts and account authorization are independent evidence.

## Live platform evidence

```sh
npm run registry:universal:live -- --config <wrangler-config> --database <D1-name-or-binding>
```

Add `--details` to include platform tool keys and workflow revisions. This is an
explicit, read-only Wrangler query against the selected database, using already
authorized local credentials. It does not query account-owned records, execute
a tool, install a workflow, modify D1 or persist live rows in the generated
catalog. The output distinguishes canonical MCP matches, source-only operation
descriptors, deployed records outside source, and live graph revisions. An
exact name/revision overlap is just inventory evidence, not proof of equivalent
handler implementation or authorization.

The existing `inspectUniversalRegistry` API supports account-scoped reconciliation
when its trusted host supplies verified scope. It is not invoked by package
generation. Account data and deployment-specific names never enter the tarball.
