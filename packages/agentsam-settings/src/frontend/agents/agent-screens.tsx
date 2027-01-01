import { useRef, useState } from "react";
import type { SettingsAgent, SettingsAgentDraft, SettingsHost, SettingsSnapshot } from "../../contracts/index";
import type { AgentProfileTab } from "../agent-identity-surface";
import { AgentBuilder } from "./agent-builder";
import { AgentProfile } from "./agent-profile";
import { agentDraft, draftProblem } from "./draft";
import { AgentEnvironmentForm, AgentVaultPanel } from "./resources";
import { agentsHref } from "./routes";
import { draftFromTemplate } from "./templates";

const SECTIONS: AgentProfileTab[] = ["Activity", "Permissions", "Computer", "Identity", "Mail"];

type ScreenProps = { snapshot: SettingsSnapshot; host: SettingsHost; onChanged: () => Promise<void>; go: (href: string) => void };

function useDraft(initial: () => SettingsAgentDraft) {
  const [draft, setDraft] = useState(initial);
  const baseline = useRef(draft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  return {
    draft, saving, error,
    dirty: JSON.stringify(draft) !== JSON.stringify(baseline.current),
    onChange: (patch: Partial<SettingsAgentDraft>) => setDraft(current => ({ ...current, ...patch })),
    async run(action: () => Promise<void>) {
      setSaving(true); setError("");
      try { await action(); baseline.current = draft; return true; }
      catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save this agent."); return false; }
      finally { setSaving(false); }
    },
    setError,
  };
}

const discard = (dirty: boolean) => !dirty || window.confirm("Discard unsaved changes?");

export function NewAgentScreen({ snapshot, host, onChanged, go, template }: ScreenProps & { template: string | null }) {
  const form = useDraft(() => draftFromTemplate(template, snapshot.agentTemplates ?? [], snapshot.agents));
  async function save() {
    const problem = draftProblem(form.draft);
    if (problem) { form.setError(problem); return; }
    if (await form.run(async () => { await host.saveAgent!(form.draft); await onChanged(); })) go(agentsHref.tab("agents"));
  }
  return <AgentBuilder draft={form.draft} onChange={form.onChange} models={snapshot.models} saving={form.saving} error={form.error}
    onSave={() => void save()} onCancel={() => { if (discard(form.dirty)) go(agentsHref.tab("agents")); }} />;
}

export function AgentScreen({ snapshot, host, onChanged, go, agent, section }: ScreenProps & { agent: SettingsAgent; section: string | null }) {
  const form = useDraft(() => agentDraft(agent));
  const tab = SECTIONS.find(item => item.toLowerCase() === section) ?? "Identity";
  async function save() {
    const problem = draftProblem(form.draft);
    if (problem) { form.setError(problem); return; }
    await form.run(async () => { await host.saveAgent!(form.draft, agent.id); await onChanged(); });
  }
  async function archive() {
    if (!window.confirm(`Archive ${agent.name}? You can enable it again from this page.`)) return;
    if (await form.run(async () => { await host.archiveAgent!(agent.id); await onChanged(); })) go(agentsHref.tab("agents"));
  }
  return <div className="space-y-5"><AgentProfile agent={agent} host={host} draft={form.draft} onChange={form.onChange} models={snapshot.models}
    tab={tab} onTab={next => go(agentsHref.agent(agent.id, next.toLowerCase()))} saving={form.saving} dirty={form.dirty} error={form.error}
    onSave={() => void save()} onArchive={() => void archive()} />
    {tab === "Computer" && !agent.readOnly && <AgentEnvironmentForm agent={agent} host={host} onChanged={onChanged} />}
    {tab === "Permissions" && !agent.readOnly && <AgentVaultPanel agent={agent} host={host} onChanged={onChanged} />}
  </div>;
}
