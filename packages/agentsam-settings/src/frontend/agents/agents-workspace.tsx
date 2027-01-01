import { useEffect, useRef, useState } from "react";
import type { SettingsAgent, SettingsAgentDraft, SettingsHost, SettingsSnapshot } from "../../contracts/index";
import type { AgentProfileTab } from "../agent-identity-surface";
import { AgentBuilder } from "./agent-builder";
import { AgentDirectory } from "./agent-directory";
import { AgentProfile } from "./agent-profile";
import { agentDraft, draftFromCompanion, draftProblem, freshAgent, slugify, uniqueSlug } from "./draft";

const TABS: AgentProfileTab[] = ["Activity", "Permissions", "Computer", "Identity", "Mail"];

/** Keeps ?agent=&tab= in the address bar so refresh and shared links reopen the same profile. */
function writeLocation(agentId: string | null, tab?: AgentProfileTab) {
  const url = new URL(window.location.href);
  if (agentId) url.searchParams.set("agent", agentId); else url.searchParams.delete("agent");
  if (tab) url.searchParams.set("tab", tab.toLowerCase()); else url.searchParams.delete("tab");
  window.history.replaceState(window.history.state, "", url);
}

export function AgentsWorkspace({ snapshot, host, onChanged }: {
  snapshot: SettingsSnapshot; host: SettingsHost; onChanged: () => Promise<void>;
}) {
  const [screen, setScreen] = useState<"list" | "new" | "profile">("list");
  const [selected, setSelected] = useState<SettingsAgent | null>(null);
  const [tab, setTab] = useState<AgentProfileTab>("Identity");
  const [draft, setDraft] = useState<SettingsAgentDraft>(freshAgent);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const baseline = useRef<SettingsAgentDraft>(draft);
  const restored = useRef(false);
  const companions = host.listAgentCompanions?.() ?? [];
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline.current);

  function begin(next: SettingsAgentDraft) {
    baseline.current = next;
    setDraft(next);
    setError("");
  }
  function openAgent(agent: SettingsAgent, nextTab: AgentProfileTab = "Identity") {
    begin(agentDraft(agent));
    setSelected(agent); setTab(nextTab); setScreen("profile");
    writeLocation(agent.id, nextTab);
  }
  function openBuilder(next: SettingsAgentDraft) {
    begin(next);
    setSelected(null); setScreen("new");
  }
  function leave() {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    setSelected(null); setScreen("list"); setError("");
    writeLocation(null);
  }

  useEffect(() => {
    if (restored.current || !snapshot.agents.length) return;
    restored.current = true;
    const params = new URLSearchParams(window.location.search);
    const agent = snapshot.agents.find(a => a.id === params.get("agent"));
    if (agent) openAgent(agent, TABS.find(t => t.toLowerCase() === params.get("tab")));
  }, [snapshot.agents]);

  async function save() {
    if (!host.saveAgent) return;
    const problem = draftProblem(draft);
    if (problem) { setError(problem); return; }
    setSaving(true); setError("");
    try {
      await host.saveAgent(draft, selected?.id);
      await onChanged();
      baseline.current = draft;
      if (!selected) setScreen("list");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this agent.");
    } finally { setSaving(false); }
  }
  async function archive() {
    if (!host.archiveAgent || !selected || !window.confirm(`Archive ${selected.name}? You can enable it again from its profile.`)) return;
    setSaving(true); setError("");
    try {
      await host.archiveAgent(selected.id);
      await onChanged();
      setSelected(null); setScreen("list"); writeLocation(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to archive agent.");
    } finally { setSaving(false); }
  }

  const onChange = (patch: Partial<SettingsAgentDraft>) => setDraft(current => ({ ...current, ...patch }));

  if (screen === "new") return <AgentBuilder draft={draft} onChange={onChange} models={snapshot.models}
    onSave={() => void save()} onCancel={leave} saving={saving} error={error} />;
  if (screen === "profile" && selected) return <AgentProfile agent={selected} host={host} draft={draft} onChange={onChange}
    models={snapshot.models} tab={tab} onTab={next => { setTab(next); writeLocation(selected.id, next); }}
    onSave={() => void save()} onBack={leave} onArchive={() => void archive()} saving={saving} dirty={dirty} error={error} />;

  return <>
    {snapshot.agentError && <p role="alert" className="text-sm text-[var(--settings-warning-ink)]">{snapshot.agentError}</p>}
    <AgentDirectory agents={snapshot.agents} companions={companions} canCreate={Boolean(host.saveAgent)}
      templates={snapshot.agentTemplates ?? []} onOpen={openAgent} onCreate={() => openBuilder(freshAgent())}
      onUse={companion => openBuilder(draftFromCompanion(companion, snapshot.agents, snapshot.agentTemplates))}
      onUseTemplate={template => openBuilder({ ...agentDraft(template), slug: uniqueSlug(template.slug || slugify(template.name), snapshot.agents), modelId: "", active: true })} />
  </>;
}
