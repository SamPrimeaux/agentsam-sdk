import type { SettingsAgent } from "../../contracts/index";
import { agentDraft, freshAgent, slugify, uniqueSlug } from "./draft";

/** A template only prefills a draft. It never carries credentials, permissions or machine access. */
const STARTERS = [
  ["incident-response", "Incident response", "Investigate production problems from logs, runbooks, code and deployment history.",
    "Establish the affected service, symptoms, time window and user impact. Gather evidence before naming a cause. Propose the safest next step and ask before changing production."],
  ["issue-investigator", "Issue investigator", "Trace a bug report to its cause and propose a fix with evidence.",
    "Reproduce the report, find the responsible code, and explain the cause with file references. Propose the smallest fix and run the relevant tests."],
  ["data-analyst", "Data analyst", "Answer business questions from the datasets you give it access to.",
    "Restate the question, inspect the schema before querying, and show the query behind every number. Say when the data cannot answer the question."],
  ["document-review", "Document review", "Check batches of documents against your policies and flag discrepancies.",
    "Compare each document with the supplied policy. Quote the clause behind every finding and separate confirmed problems from things to verify."],
] as const;

export function agentTemplates(saved: SettingsAgent[] = []) {
  return [
    ...saved.map(row => ({ key: row.id, name: row.name, description: row.description || "", draft: agentDraft(row) })),
    ...STARTERS.map(([key, name, description, instructions]) =>
      ({ key, name, description, draft: { ...freshAgent(), name, slug: key, description, instructions } })),
  ];
}

export function draftFromTemplate(key: string | null, saved: SettingsAgent[], agents: SettingsAgent[]) {
  const template = agentTemplates(saved).find(item => item.key === key);
  if (!template) return freshAgent();
  const slug = uniqueSlug(template.draft.slug || slugify(template.name), agents);
  return { ...template.draft, slug, modelId: "", reasoningEffort: "auto", active: true };
}

export function TemplateCatalog({ saved, onUse, canCreate }: { saved: SettingsAgent[]; onUse: (key: string) => void; canCreate: boolean }) {
  return <div className="grid gap-3 sm:grid-cols-2">
    {agentTemplates(saved).map(template => <button key={template.key} type="button" disabled={!canCreate} onClick={() => onUse(template.key)}
      className="rounded-2xl border border-border/70 p-5 text-left hover:bg-muted disabled:opacity-40">
      <span className="block text-sm font-semibold">{template.name}</span>
      <span className="mt-1 block text-xs leading-5 text-muted-foreground">{template.description}</span>
    </button>)}
  </div>;
}
