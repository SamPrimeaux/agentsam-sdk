import type { SettingsAgent, SettingsAgentCompanion, SettingsAgentDraft } from "../../contracts/index";

export const freshAgent = (): SettingsAgentDraft => ({
  name: "", slug: "", description: "", instructions: "", modelId: "",
  allowedTools: [], runInBackground: false, sandboxMode: "workspace-write",
  reasoningEffort: "auto", maxConcurrentThreads: 3, active: true,
});

export function agentDraft(row: SettingsAgent): SettingsAgentDraft {
  return {
    name: row.name, slug: row.slug || row.role || "",
    description: row.description || "", instructions: row.instructions || "",
    modelId: row.modelId || "", allowedTools: row.allowedTools || [],
    runInBackground: row.runInBackground === true,
    sandboxMode: row.sandboxMode === "read-only" ? "read-only" : "workspace-write",
    reasoningEffort: row.reasoningEffort || "auto",
    maxConcurrentThreads: row.maxConcurrentThreads || 3, active: row.active !== false,
  };
}

export const slugify = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64);

export function uniqueSlug(base: string, agents: SettingsAgent[]) {
  const taken = new Set(agents.map(agent => agent.slug));
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

/** "geaux-2" still belongs to the geaux character. */
export function companionFor(slug: string | undefined, companions: SettingsAgentCompanion[]) {
  return companions.find(item => item.id === slug)
    ?? companions.find(item => item.id === slug?.replace(/-\d+$/, ""));
}

export function draftFromCompanion(
  companion: SettingsAgentCompanion, agents: SettingsAgent[], templates: SettingsAgent[] = [],
): SettingsAgentDraft {
  const template = templates.find(item => item.slug === companion.id);
  const base = template ? agentDraft(template) : freshAgent();
  return {
    ...base,
    name: companion.name,
    slug: uniqueSlug(companion.id, agents),
    description: base.description || companion.description || "",
    instructions: base.instructions || (companion.description ? `You are ${companion.name}. ${companion.description}` : ""),
    modelId: "",
    active: true,
  };
}

export function draftProblem(draft: SettingsAgentDraft) {
  if (!draft.name.trim()) return "Give your agent a name.";
  if (!draft.slug.trim()) return "Add a short identifier.";
  if (draft.instructions.trim().length < 8) return "Write instructions of at least 8 characters.";
  return "";
}
