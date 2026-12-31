# User-global AgentSam instructions

**Contract owner:** SDK instruction compiler (`src/lib/agent-instructions.js`)  
**Scope:** The *current operating-system user's* AgentSam CLI / Local Studio sessions, across repository boundaries. This is an opt-in file, not a bundled company-wide default.

## Precedence and source authority

When available, AgentSam compiles instruction sources in this order:

1. `~/.agentsam/AGENTSAM.md` — optional user-global instructions.
2. `AGENTSAM.md` discovered within the current repository — stable project runtime contract.
3. `.agentsamrules` discovered within that repository — project-specific rules.

Global instructions apply even in a repository with no AgentSam files. Repository files are not modified, copied, or seeded by this loader. All compiled sources retain their path and SHA-256 hash. Provider compatibility files (`AGENTS.md`, `CLAUDE.md`) are *not* independent rule authority.

Each scope has a distinct role. User-global policy may define the owner's standards across projects; project files specify constraints and implementation details. When a project conflicts with the user's global policy, surface the conflict instead of silently loosening the global requirement. System-level safety, authorization, and runtime contracts remain higher authority than any editable instruction file.

## Owner-managed installation

Create an ordinary UTF-8 Markdown file at `~/.agentsam/AGENTSAM.md`. For InnerAnimalMedia, its canonical owner-wide experience law is maintained in `SamPrimeaux/inneranimalmedia` at `docs/standards/INNERANIMALMEDIA_EXPERIENCE_STANDARD.md`. Install a copy or explicitly managed symlink as the *user's* global file; do not add the entire InnerAnimalMedia source tree as an SDK dependency.

Example for a developer who has the InnerAnimalMedia repository checked out under their home directory:

```bash
mkdir -p "$HOME/.agentsam"
ln -s "$HOME/inneranimalmedia/docs/standards/INNERANIMALMEDIA_EXPERIENCE_STANDARD.md" "$HOME/.agentsam/AGENTSAM.md"
```

The symlink keeps one editable source of truth; use a regular file when no reliable checked-out source is present. Do not overwrite an existing user-global file without reviewing it first.

## Portable / hosted operation

- No user-global policy file is created or shipped by the SDK.
- The reader uses the current user's home directory by default. The `globalFilename` option can select an explicit, authorized file, and `globalFilename: null` disables it for isolated or hosted contexts.
- **Multi-tenant hosts must not implicitly treat the server process's home directory as a customer's policy authority.** Pass a tenant-authorized file or `null` at the call site. Do not allow one user's instructions to bleed into another user's run.
- Rules loading never authenticates providers, changes permissions, performs actions, or changes the authoritative repository data. It only composes instruction text.

## Instruction loading and budgets

Autoload is opt-in for agent turns: pass `autoloadInstructions: true` or configure `"instructions": {"autoload": true}` in the project configuration. Lightweight commands do not need instruction compilation. Calling the compiler directly explicitly retrieves the configured sources.

The compiler deduplicates identical content by hash. With an explicit `maxChars`, oversized instructions normally reject with `AGENTSAM_INSTRUCTION_BUDGET_EXCEEDED` and source/budget evidence. The default 24,000-character budget can shed whole global then runtime sources, retaining project rules and reporting the degradation; warning mode instead retains the complete text and reports overflow. These are existing compiler behaviors, not guarantees of provider token spend. Do not rely on any optional prompt source to enforce authorization or safety.

Keep always-loaded guidance small; put detailed workflows, examples and domain requirements in scoped references or skills. Never load them all as a startup requirement. Live identity, capability, progress, usage, and release state must be read from the appropriate runtime authority, not an instruction file. Record instruction source hashes and actual provider usage; character counts are a planning proxy, not token billing.

For an actual CLI model request, `runResponsesAgent(..., { onPreparedTurn })` records the exact effective `instructions` and an `instruction_receipt` with the source hashes used for that turn. These data can contain sensitive repository policy; log only into an authorized diagnostic context, never default provider logs or public telemetry. Hosted/multi-tenant use must pass `globalFilename: null` unless the user has specifically authorized a tenant-owned rules path.

## Configurable turn profiles (SDK and CLI)

Profiles are optional context-composition preferences, not fixed personas or authority. A profile may carry user-authored instructions; there are no built-in identities, model defaults or customer-specific prompts. The account-owned subagent profile store (Settings → Agents) remains the authority for delegated agents and their permissions. This SDK configuration is a local project preset, not a second account-profile store or a new session/context database.

Add a named preset to the existing `.agentsam/config.json` under `instructions.profiles`. Set `instructions.profile` only if the project intentionally wants that default. For example (names are arbitrary user choices):

```json
{
  "instructions": {
    "autoload": true,
    "profiles": {
      "brief": { "context": "conversation", "tools": "none" },
      "evidence": { "context": "project", "tools": "discover" },
      "research": { "context": "conversation", "tools": "discover", "instructions": "Cite evidence and label uncertainties." }
    }
  }
}
```

- `context: auto` (default) retains conservative intent routing. `project` selects the existing compact project card and eligible instruction pack. `conversation` skips automatic project-card discovery but retains explicitly provided evidence and existing provider/session continuation.
- `tools: auto` normally follows context; `discover` requests the existing progressive tool surface; `none` exposes no tools and rejects calls carried over from earlier provider turns. No profile can grant access, override approvals, change identity, or bypass capability authorization.
- `instructions` is optional user-authored guidance, not an executable policy. It supplements applicable project instructions and explicit skills; a host's explicit `instructions` override is retained. Model, service tier, execution grants and runtime selection continue through their existing authorities.
- Project autoload stays opt-in. A project/tool-discovery turn respects it, and a tool-free conversation may explicitly opt in through the host. No project instruction pack is compiled for normal lightweight, tool-free conversation.
- Selection: explicit caller preset name/object, then configured project default, then automatic behavior. Explicit SDK `agentProfile: null` bypasses project presets. Unknown names or unsupported fields fail before inference. A hosted caller must supply vetted per-user preferences, a scoped project, and `globalFilename: null` unless a tenant-authorized path is provided.

```bash
agentsam context --instructions --agent-profile brief --json
agentsam exec --agent-profile brief --prompt "Explain cache coherence" --json
agentsam shell --agent-profile evidence
```

SDK callers use the same selector, e.g. `runAgentSamTurn({ ...existingOptions, agentProfile: { context: "conversation", tools: "none" } })`. The existing context resolver, capability catalog, usage preflight and provider continuation remain authoritative; profiles do not duplicate them. The prepared-turn and result receipts carry selected profile metadata, effective context and tool behavior, and hash/length of its guidance without duplicating its text. The context command reports candidate settings, not actual provider usage.

These turn preferences are not a complete coding-agent shell, agent profile or session contract. A real agent session also needs durable identity and workspace scope, model/provider routing, capabilities and discovery, shell/PTY and execution environment, grants and approvals, lifecycle, cancellation, continuation, artifacts and receipts. Those remain separate existing runtime authorities; do not infer a whole agent or companion identity from this preference object.

The current implementation covers the SDK Responses runner and its CLI execution path. Hosted UI/account-profile selection and native application-server transport need to pass the same selected preference at their existing host boundary; they are not claimed as shipped by this change.

## Verify the effective rules

Inspect local candidate sources without a model call or revealing their prose:

```bash
agentsam context --instructions --json
```

The report describes candidate sources and the project autoload setting, not an actual provider request. Actual token usage and effective turn sources belong to turn receipts.

The compiler is exported from the SDK:

```js
import { compileAgentInstructions } from '@inneranimalmedia/agentsam-sdk';
const rules = compileAgentInstructions(process.cwd());
console.log(rules.sources.map(({ id, path, hash }) => ({ id, path, hash })));
console.log(rules.content.includes('Craft over spectacle. Substance over promises.'));
```

Expected with the InnerAnimalMedia file installed: the source list begins with `global`, followed by whichever repository instruction files exist. A clean repository can have `global` as its only source. A missing global file is not treated as a required dependency.
