# Geaux

One founder’s operating partner, sixteen engineering specialties and thirty-six executive procedures, multiple delivery surfaces. The sole authored skill lives at the SDK's `skills/agentsam-geaux`. This package's build projects that source into a portable plugin, without adding an agent runtime or maintaining parallel prompts.

## CLI

After publishing the matching SDK and Geaux versions:
```sh
npm install @inneranimalmedia/geaux
npx geaux doctor
npx geaux --prompt "Review and repair the repository's execution invariants"
npx geaux skills --list
npx geaux skills engineering-delegation
npx geaux skills cash-flow-management
npx geaux skills --references
npx geaux run tree <parent_run_id> --json
```
Use normal AgentSam authentication, model configuration, runtime permissions and account settings. Doctor fails if the SDK has different skill bytes; publish the matching SDK first. The CLI uses the existing SDK executable, preserves the working directory and arguments, and does not overwrite curated local overrides. Doctor validates distribution parity only, not live authorization or model calls.

The executive selector (`geaux skills executive-skill-index`) maps actual business decisions to discrete procedures. `geaux skills --list` lists metadata only; retrieving a skill reads only that reference. Full reference retrieval is explicit. The coding turn continues to use the existing Geaux runtime binding.

## GPT/Codex plugin

The same installed package contains `.codex-plugin/plugin.json`, the portable plugin manifest, and the principal skill plus fifty-two exact specialty projections. `npx geaux plugin-path` supplies the installed directory for compatible plugin hosts. ChatGPT installation is a separate host-authorized action; npm cannot register a ChatGPT plugin, connect an MCP server, provision credentials or grant tool access. For full-stack execution, connect the existing AgentSam runtime integration via the host and configure the existing account. No new backend, vault, workflow or agent scheduler is created. Existing Geaux artwork and installed plugin audience are preserved by a separate guarded host update when projecting this release into the existing plugin. No artwork is claimed to be embedded in this distribution.

See [multi-agent implementation](https://github.com/SamPrimeaux/agentsam-sdk/blob/main/docs/GEAUX_MULTI_AGENT.md). Child runtime capabilities remain dependent on the SDK/ACP deployment; the package does not establish live model-operated delegation or enforced session budgets.

## Build / release

From the repository:
```sh
npm --prefix packages/geaux test
npm pack ./packages/geaux --dry-run --json
npm pack ./packages/geaux
```
The prepack procedure stages exact source and runs distribution tests. Inspect the resulting tarball, verify a clean install with the matching published SDK, prove an authenticated coding turn and authorized hosted connector independently, then publish the tarball through the owner-approved npm release flow. Do not publish the SDK's source branch or this package merely because pack succeeded. Use source, package and live acceptance evidence separately.
