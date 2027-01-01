import { useState } from "react";
import { Bot, Plus } from "lucide-react";
import type { SettingsAgent, SettingsAgentCompanion, SettingsModel } from "../../contracts/index";
import { companionFor } from "./draft";
import { Empty, primaryClass, Row, Rows, SearchInput } from "./ui";

export function AgentRegistry({ agents, companions, models, onOpen, onCreate, canCreate }: {
  agents: SettingsAgent[]; companions: SettingsAgentCompanion[]; models: SettingsModel[];
  onOpen: (agent: SettingsAgent) => void; onCreate: () => void; canCreate: boolean;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = agents.filter(a => !needle || [a.name, a.slug, a.description].some(v => v?.toLowerCase().includes(needle)));
  if (!agents.length) return <Empty action={<button type="button" disabled={!canCreate} onClick={onCreate} className={primaryClass}><Plus size={16} /> Create agent</button>}>
    No agents yet. An agent is a saved definition: identity, instructions, model and tools.
  </Empty>;
  return <div className="space-y-4">
    <SearchInput label="Search agents" value={query} onChange={setQuery} />
    <Rows>{shown.map(agent => {
      const art = companionFor(agent.slug, companions)?.portraitUrl;
      return <Row key={agent.id} onOpen={() => onOpen(agent)} label={"Open " + agent.name}>
        <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-full border border-border/70 bg-muted">
          {art ? <img src={art} alt="" loading="lazy" className="size-full object-cover" /> : <Bot size={18} aria-hidden />}
        </span>
        <span className="min-w-40 flex-1">
          <span className="block font-semibold">{agent.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{agent.description || agent.slug}</span>
        </span>
        <span className="text-xs text-muted-foreground">{models.find(m => m.id === agent.modelId)?.name || agent.modelId || "No model"}</span>
        <span className="rounded-full border border-border px-2 py-0.5 text-xs">{agent.active ? "Enabled" : "Archived"}</span>
      </Row>;
    })}</Rows>
    {!shown.length && <p className="text-center text-sm text-muted-foreground">No matches.</p>}
  </div>;
}
