import { useState, type ReactNode } from "react";
import { ExternalLink, X } from "lucide-react";
import type { SettingsAgentDraft, SettingsModel } from "../../contracts/index";
import { AgentInstructionsEditor } from "../agent-instructions-editor";
import { slugify } from "./draft";

export type SectionProps = {
  draft: SettingsAgentDraft;
  onChange: (patch: Partial<SettingsAgentDraft>) => void;
};

export const inputClass = "agent-profile-field w-full min-h-11 rounded-xl border border-border bg-background px-3 py-2 text-sm";

export function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <section className="space-y-4 rounded-2xl border border-border/70 p-5">
    <div><h3 className="text-sm font-semibold">{title}</h3>{hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}</div>
    {children}
  </section>;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block space-y-1.5 text-sm"><span className="font-medium">{label}</span>{children}</label>;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (next: boolean) => void }) {
  return <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
    <span>{label}</span><input type="checkbox" role="switch" className="size-4" checked={checked} onChange={event => onChange(event.target.checked)} />
  </label>;
}

export function IdentitySection({ draft, onChange, lockSlug }: SectionProps & { lockSlug?: boolean }) {
  return <Card title="Identity">
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Name"><input className={inputClass} value={draft.name}
        onChange={event => onChange(lockSlug || (draft.slug && draft.slug !== slugify(draft.name))
          ? { name: event.target.value }
          : { name: event.target.value, slug: slugify(event.target.value) })} /></Field>
      <Field label="Identifier"><input className={inputClass} value={draft.slug} autoCapitalize="none"
        onChange={event => onChange({ slug: event.target.value.toLowerCase() })} /></Field>
    </div>
    <Field label="Description"><textarea rows={2} className={inputClass} value={draft.description}
      placeholder="What this agent is for" onChange={event => onChange({ description: event.target.value })} /></Field>
  </Card>;
}

export function InstructionsSection({ draft, onChange, readOnly, onSave, saving, error }: SectionProps & {
  readOnly?: boolean; onSave: () => void; saving: boolean; error: string;
}) {
  const [open, setOpen] = useState(false);
  return <Card title="Instructions" hint="The role, how to work, and what to be careful about.">
    <textarea aria-label="Agent instructions" rows={12} className={inputClass + " leading-relaxed"} value={draft.instructions}
      onChange={event => onChange({ instructions: event.target.value })} />
    <button type="button" disabled={readOnly} onClick={() => setOpen(true)}
      className="agent-profile-action inline-flex min-h-11 items-center gap-2 rounded-xl border border-border px-4 text-sm">
      <ExternalLink size={14} /> Open document editor
    </button>
    <AgentInstructionsEditor open={open} title="SOUL.md" value={draft.instructions}
      onChange={instructions => onChange({ instructions })} onClose={() => setOpen(false)}
      onSave={onSave} saving={saving} saveDisabled={Boolean(readOnly)} error={error} />
  </Card>;
}

export function ModelSection({ draft, onChange, models }: SectionProps & { models: SettingsModel[] }) {
  const available = [...new Map(models.filter(m => m.enabled && m.visible !== false).map(m => [m.id, m])).values()];
  const current = available.find(m => m.id === draft.modelId);
  const efforts = ["auto", ...(current?.reasoningEfforts || [])];
  return <Card title="Model">
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Model"><select className={inputClass} value={draft.modelId}
        onChange={event => onChange({ modelId: event.target.value, reasoningEffort: "auto" })}>
        <option value="">Choose a model</option>
        {draft.modelId && !current && <option value={draft.modelId}>{draft.modelId} (saved; not verified)</option>}
        {available.map(m => <option key={m.id} value={m.id}>{m.provider}: {m.name}</option>)}
      </select></Field>
      <Field label="Reasoning effort"><select className={inputClass} value={draft.reasoningEffort}
        onChange={event => onChange({ reasoningEffort: event.target.value })}>
        {!efforts.includes(draft.reasoningEffort) && <option value={draft.reasoningEffort}>{draft.reasoningEffort} (saved; not verified)</option>}
        {efforts.map(value => <option key={value} value={value}>{value === "auto" ? "Model default" : value}</option>)}
      </select></Field>
    </div>
    {!available.length && <p className="text-xs text-muted-foreground">Connect a provider under Customize to choose a model.</p>}
  </Card>;
}

export function ToolsSection({ draft, onChange }: SectionProps) {
  const [entry, setEntry] = useState("");
  const add = () => {
    const next = entry.split(",").map(t => t.trim()).filter(Boolean);
    if (next.length) onChange({ allowedTools: [...new Set([...draft.allowedTools, ...next])] });
    setEntry("");
  };
  return <Card title="Tools" hint="Tool names or patterns this agent may use. Your account approval policy still applies.">
    {draft.allowedTools.length > 0 && <ul className="flex flex-wrap gap-2">
      {draft.allowedTools.map(tool => <li key={tool} className="flex items-center gap-1 rounded-full border border-border py-1 pl-3 pr-1 font-mono text-xs">
        {tool}
        <button type="button" aria-label={`Remove ${tool}`} className="grid size-7 place-items-center rounded-full hover:bg-muted"
          onClick={() => onChange({ allowedTools: draft.allowedTools.filter(t => t !== tool) })}><X size={12} /></button>
      </li>)}
    </ul>}
    <div className="flex gap-2">
      <input aria-label="Add a tool" className={inputClass} value={entry} onChange={event => setEntry(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }} placeholder="Tool name or pattern" />
      <button type="button" className="agent-profile-action rounded-xl border border-border px-4 text-sm" onClick={add}>Add</button>
    </div>
  </Card>;
}

export function ComputerSection({ draft, onChange }: SectionProps) {
  return <Card title="Computer" hint="How this agent works in a workspace.">
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="File access"><select className={inputClass} value={draft.sandboxMode}
        onChange={event => onChange({ sandboxMode: event.target.value as SettingsAgentDraft["sandboxMode"] })}>
        <option value="workspace-write">Read and write (approval rules apply)</option>
        <option value="read-only">Read-only</option>
      </select></Field>
      <Field label="Concurrent threads"><select className={inputClass} value={draft.maxConcurrentThreads}
        onChange={event => onChange({ maxConcurrentThreads: Number(event.target.value) })}>
        {[1, 2, 3, 4, 5, 6, 8, 10, 12].map(n => <option key={n} value={n}>{n}</option>)}
      </select></Field>
    </div>
    <Toggle label="Run in the background" checked={draft.runInBackground} onChange={runInBackground => onChange({ runInBackground })} />
    <Toggle label="Agent enabled" checked={draft.active} onChange={active => onChange({ active })} />
  </Card>;
}
