import { useState } from "react";
import { Bot, Plus, Search } from "lucide-react";
import type { SettingsAgent, SettingsAgentCompanion } from "../../contracts/index";
import { companionFor } from "./draft";
import { inputClass } from "./sections";

function Portrait({ companion, name }: { companion?: SettingsAgentCompanion; name: string }) {
  return <span className="grid size-20 place-items-center overflow-hidden rounded-full border border-border/70 bg-muted">
    {companion ? <img src={companion.portraitUrl} alt={name} loading="lazy" className="size-full object-cover" /> : <Bot size={32} aria-hidden />}
  </span>;
}

const cardClass = "agent-profile-card flex flex-col items-center gap-3 rounded-2xl border border-border/70 p-5 text-center transition-colors hover:border-[var(--profile-accent)]";

export function AgentDirectory({ agents, companions, templates, onOpen, onUse, onUseTemplate, onCreate, canCreate }: {
  agents: SettingsAgent[];
  companions: SettingsAgentCompanion[];
  /** Platform templates that have no InnerAnimal character. */
  templates: SettingsAgent[];
  onUseTemplate: (template: SettingsAgent) => void;
  onOpen: (agent: SettingsAgent) => void;
  onUse: (companion: SettingsAgentCompanion) => void;
  onCreate: () => void;
  canCreate: boolean;
}) {
  const [tab, setTab] = useState<"mine" | "catalog">(agents.length ? "mine" : "catalog");
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = (...values: (string | undefined)[]) => !needle || values.some(v => v?.toLowerCase().includes(needle));
  const mine = agents.filter(a => matches(a.name, a.slug, a.description));
  const catalog = companions.filter(c => matches(c.name, c.description, c.capabilities?.join(" ")));

  const extras = templates.filter(t => !companionFor(t.slug, companions) && matches(t.name, t.description));

  return <section className="space-y-5 py-2">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div role="tablist" aria-label="Agents" className="flex gap-1 rounded-full border border-border p-1">
        {([["mine", `Your agents (${agents.length})`], ["catalog", "InnerAnimals"]] as const).map(([id, label]) =>
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={"min-h-9 rounded-full px-4 text-sm " + (tab === id ? "bg-muted font-medium" : "text-muted-foreground")}>{label}</button>)}
      </div>
      <button type="button" disabled={!canCreate} onClick={onCreate}
        className="agent-profile-primary inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold disabled:opacity-40">
        <Plus size={16} /> New agent
      </button>
    </div>
    <label className="relative block">
      <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
      <input type="search" aria-label="Search agents" placeholder="Search by name or skill" value={query}
        onChange={event => setQuery(event.target.value)} className={inputClass + " pl-9"} />
    </label>
    <div className="agent-profile-grid">
      {tab === "mine" ? mine.map(agent =>
        <button key={agent.id} type="button" onClick={() => onOpen(agent)} aria-label={"Open profile for " + agent.name} className={cardClass}>
          <Portrait companion={companionFor(agent.slug, companions)} name={agent.name} />
          <span className="text-sm font-semibold">{agent.name}</span>
          <span className="line-clamp-2 text-xs text-muted-foreground">{agent.description || agent.slug}</span>
          <span className="text-xs text-muted-foreground">{agent.active ? "Enabled" : "Archived"}</span>
        </button>)
      : catalog.map(companion =>
        <button key={companion.id} type="button" disabled={!canCreate} onClick={() => onUse(companion)} aria-label={"Create from " + companion.name} className={cardClass}>
          <Portrait companion={companion} name={companion.name} />
          <span className="text-sm font-semibold">{companion.name}</span>
          <span className="line-clamp-3 text-xs text-muted-foreground">{companion.description}</span>
        </button>)}
      {tab === "catalog" && extras.map(template =>
        <button key={template.id} type="button" disabled={!canCreate} onClick={() => onUseTemplate(template)} aria-label={"Create from " + template.name} className={cardClass}>
          <Portrait name={template.name} />
          <span className="text-sm font-semibold">{template.name}</span>
          <span className="line-clamp-3 text-xs text-muted-foreground">{template.description}</span>
        </button>)}
    </div>
    {!(tab === "mine" ? mine.length : catalog.length + extras.length) && <p className="py-8 text-center text-sm text-muted-foreground">
      {needle ? "No matches." : "No agents yet. Pick an InnerAnimal or create one from scratch."}
    </p>}
  </section>;
}
