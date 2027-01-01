import { ChevronLeft } from "lucide-react";
import type { SettingsAgent, SettingsHost, SettingsModel } from "../../contracts/index";
import { AgentIdentitySurface, type AgentProfileTab } from "../agent-identity-surface";
import { ComputerSection, IdentitySection, InstructionsSection, ModelSection, ToolsSection, type SectionProps } from "./sections";

export function AgentProfile({ agent, host, draft, onChange, models, tab, onTab, onSave, onBack, onArchive, saving, dirty, error }: SectionProps & {
  agent: SettingsAgent; host: SettingsHost; models: SettingsModel[];
  tab: AgentProfileTab; onTab: (tab: AgentProfileTab) => void;
  onSave: () => void; onBack: () => void; onArchive: () => void;
  saving: boolean; dirty: boolean; error: string;
}) {
  const editing = tab === "Permissions" || tab === "Computer" || tab === "Identity";
  return <section className="space-y-5 py-2">
    <button type="button" onClick={onBack} className="agent-profile-back text-sm"><ChevronLeft size={18} /> All agents</button>
    <AgentIdentitySurface key={agent.id} agent={agent} draft={draft} host={host} tab={tab} onTab={onTab} />
    {tab === "Identity" && <div className="space-y-5">
      <IdentitySection draft={draft} onChange={onChange} lockSlug />
      <InstructionsSection draft={draft} onChange={onChange} readOnly={agent.readOnly || !host.saveAgent} onSave={onSave} saving={saving} error={error} />
      <ModelSection draft={draft} onChange={onChange} models={models} />
    </div>}
    {tab === "Permissions" && <ToolsSection draft={draft} onChange={onChange} />}
    {tab === "Computer" && <ComputerSection draft={draft} onChange={onChange} />}
    {error && <p role="alert" className="rounded-xl border border-border p-3 text-sm text-[var(--settings-danger-ink)]">{error}</p>}
    {(editing || dirty) && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 pt-4">
      {host.archiveAgent && agent.active
        ? <button type="button" disabled={saving || agent.readOnly} onClick={onArchive} className="min-h-11 text-sm text-muted-foreground underline underline-offset-4">Archive agent</button>
        : <span />}
      <button type="button" onClick={onSave} disabled={saving || !dirty || agent.readOnly || !host.saveAgent}
        className="agent-profile-primary min-h-11 rounded-full px-5 text-sm font-semibold disabled:opacity-40">
        {saving ? "Saving…" : "Save changes"}
      </button>
    </div>}
  </section>;
}
