import type { SettingsAgentDraft, SettingsModel } from "../../contracts/index";
import { ComputerSection, IdentitySection, InstructionsSection, ModelSection, ToolsSection, type SectionProps } from "./sections";

/** Creation is one page; the five-tab profile takes over once the agent exists. */
export function AgentBuilder({ draft, onChange, models, onSave, onCancel, saving, error }: SectionProps & {
  draft: SettingsAgentDraft; models: SettingsModel[];
  onSave: () => void; onCancel: () => void; saving: boolean; error: string;
}) {
  return <section className="space-y-5 py-2">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">New agent</h2>
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} className="agent-profile-action min-h-11 rounded-full border border-border px-5 text-sm">Cancel</button>
        <button type="button" onClick={onSave} disabled={saving} className="agent-profile-primary min-h-11 rounded-full px-5 text-sm font-semibold disabled:opacity-40">
          {saving ? "Creating…" : "Create agent"}
        </button>
      </div>
    </div>
    {error && <p role="alert" className="rounded-xl border border-border p-3 text-sm text-[var(--settings-danger-ink)]">{error}</p>}
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="space-y-5">
        <IdentitySection draft={draft} onChange={onChange} />
        <InstructionsSection draft={draft} onChange={onChange} onSave={onSave} saving={saving} error={error} />
        <ModelSection draft={draft} onChange={onChange} models={models} />
        <ToolsSection draft={draft} onChange={onChange} />
        <ComputerSection draft={draft} onChange={onChange} />
      </div>
      <aside aria-label="Configuration preview" className="h-fit rounded-2xl border border-border/70 p-4 xl:sticky xl:top-4">
        <h3 className="text-sm font-semibold">Configuration</h3>
        <pre className="mt-3 max-h-[70vh] overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-5 text-muted-foreground">{JSON.stringify(draft, null, 2)}</pre>
      </aside>
    </div>
  </section>;
}
