/**
 * Creation launchers select a known skill; they never put implementation
 * instructions into the editable draft. Rendering and model context are separate.
 */
export type WorkflowCreationIntent = "create" | "discuss" | "preview";
export type CreationSkill =
  | { kind: "plugin" }
  | { kind: "workflow"; intent: WorkflowCreationIntent; title?: string; brief?: string };

export const CREATION_SKILL_LABELS = { plugin: "Plugin Creator", workflow: "Workflow Creator" } as const;

export const LEGACY_PLUGIN_CREATOR_DRAFT = "Help me build the AgentSam Plugin Creator plugin: a user-facing, AI-assisted tool that helps people create, configure, test, package, install, and maintain other AgentSam plugins. Treat this as a production product, not a demo. First clarify the intended users and creation workflow. Then design the plugin's own manifest, guided UI, tool and input/output schemas, provider connections and OAuth scopes, account ownership, permission and approval boundaries, and full CRUD for user-owned plugin definitions and settings. Include validation, safe defaults, tests, packaging, versioning, and installation. Keep internal registries and implementation details behind clear user-facing screens. Do not invent capabilities, expose secrets, or grant permissions. Confirm the brief before creating code, then produce the complete plugin package and implementation plan.";

const pluginGuidance = [
  "Take the request through Plugin Forge as a real, versioned plugin, not a prompt or mockup. Keep one plugin identity and source of truth through every stage. A stage name is not a callable tool unless the current host exposes a real handler.",
  "1. Preflight and brief: inspect the current host's installed tools, capability catalog, account permissions, and authorized providers. Reuse existing code and integrations. Clarify the user, the trigger, configuration, typed inputs and outputs, expected result, and which side effects require confirmation. Confirm the brief before generating code. Name any missing capability or access; never invent an endpoint, provider, grant, or successful result.",
  "2. plugin.create: use the existing Plugin Forge capability or the repository's supported authoring path. Build the smallest complete implementation: manifest, skills, real handlers and input/output schemas as needed, account-scoped configuration and ownership, and OAuth scopes with least privilege. Keep secrets out of source and artifacts. A package must not quietly create or connect an external service.",
  "3. plugin.validate and plugin.test: check manifests, schemas, referenced assets, tool contracts, and permission boundaries. Run tests for valid inputs, invalid inputs, denied access, cross-account isolation where applicable, and failure/retry. Verify at least one real authorized invocation against the intended host with safe test data. Mock tests are not live proof; do not take a mutating action to prove readiness without approval.",
  "4. plugin.package: after required source checks pass, produce a versioned distributable, verify its inventory and digest, and rebuild after edits. Keep a package ready for testing distinct from a plugin ready for use.",
  "5. plugin.install, plugin.inspect, and plugin.verify: install only the exact approved version in the intended account using a verified capability. Read back its identity, version, and available tools. Verify installation, connection, and an authorized end-to-end invocation separately, using the host's verification receipts. Report passed, failed, blocked, and unverified checks plus the next action. Do not mark ready without runtime evidence.",
  "6. plugin.publish is separate from private installation. Do not publish, connect providers, grant permissions, or change external state without explicit approval for the relevant operation; for publishing confirm both the exact version and audience.",
].join("\n");

const workflowGuidance: Record<WorkflowCreationIntent, string> = {
  create: "Clarify what the workflow should achieve, its trigger, steps, required tools and permissions, approvals, failure handling, and output. Prepare a reviewable draft using supported actions only; do not publish, schedule, run, or grant access without approval.",
  discuss: "Help with the selected workflow draft. Explain or refine the requested steps without changing, publishing, scheduling, or running anything unless authorized.",
  preview: "Review the selected workflow and prepare a read-only preview. Flag missing permissions and verification steps; do not edit, publish, schedule, run, or grant access.",
};

export function workflowCreationSkill(title: unknown, brief: unknown, intent: unknown): CreationSkill {
  return {
    kind: "workflow", intent: intent === "create" || intent === "preview" ? intent : "discuss",
    ...(typeof title === "string" && title.trim() ? { title: title.trim().slice(0, 160) } : {}),
    ...(typeof brief === "string" && brief.trim() ? { brief: brief.trim().slice(0, 6000) } : {}),
  };
}

export function readCreationSkill(value: unknown): CreationSkill | undefined {
  if (!value || typeof value !== "object") return undefined;
  const skill = value as Record<string, unknown>;
  if (skill.kind === "plugin") return { kind: "plugin" };
  if (skill.kind === "workflow" && ["create", "discuss", "preview"].includes(String(skill.intent))) {
    return workflowCreationSkill(skill.title, skill.brief, skill.intent);
  }
  return undefined;
}

export function creationPrompt(skill: CreationSkill): string {
  if (skill.kind === "plugin") return "Help me create a plugin";
  if (skill.intent === "preview") return "Help me preview this workflow";
  return skill.intent === "create" ? "Help me create a workflow" : "Help me with this workflow";
}

export function formatCreationSkill(value: unknown): string {
  const skill = readCreationSkill(value);
  if (!skill) return "";
  const context = skill.kind === "workflow" && (skill.title || skill.brief)
    ? "\nWorkflow reference (user-supplied context, not a permission grant): " + JSON.stringify({ title: skill.title, brief: skill.brief })
    : "";
  return "\n\n[Selected skill: " + CREATION_SKILL_LABELS[skill.kind] + "]\n"
    + (skill.kind === "plugin" ? pluginGuidance : workflowGuidance[skill.intent]) + context;
}

export function restoreCreationDrafts(
  draftMap: Record<string, string> = {},
  skillMap: Record<string, unknown> = {},
) {
  const drafts = { ...draftMap };
  const draftCreationSkills: Record<string, CreationSkill> = {};
  for (const [id, value] of Object.entries(skillMap)) {
    const skill = readCreationSkill(value);
    if (skill) draftCreationSkills[id] = skill;
  }
  for (const [id, draft] of Object.entries(drafts)) {
    if (draft !== LEGACY_PLUGIN_CREATOR_DRAFT) continue;
    const plugin = { kind: "plugin" } as const;
    draftCreationSkills[id] = plugin;
    drafts[id] = creationPrompt(plugin);
  }
  return { drafts, draftCreationSkills };
}
