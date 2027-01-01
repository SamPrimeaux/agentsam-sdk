import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChevronRight, Plus } from "lucide-react";
import type { SettingsHost, SettingsSnapshot } from "../../contracts/index";
import { AgentScreen, NewAgentScreen } from "./agent-screens";
import { AgentRegistry } from "./registry";
import { AgentEnvironmentForm, EnvironmentList, VaultList } from "./resources";
import { AGENT_TABS, AGENTS_BASE, agentsHref, parseAgentsHref } from "./routes";
import { SessionDetail, SessionList } from "./sessions";
import { TemplateCatalog } from "./templates";
import { Empty, primaryClass } from "./ui";

/** The host router owns the address. Without one, the console keeps its own. */
export type AgentsLocation = { href: string; navigate: (href: string) => void };

export function AgentsConsole({ snapshot, host, onChanged, location, models, policy }: {
  snapshot: SettingsSnapshot; host: SettingsHost; onChanged: () => Promise<void>;
  location?: AgentsLocation; models: ReactNode; policy: ReactNode;
}) {
  const [internal, setInternal] = useState(AGENTS_BASE);
  const href = location?.href ?? internal;
  const go = useCallback((next: string) => { if (location) location.navigate(next); else setInternal(next); }, [location]);
  const route = parseAgentsHref(href);
  const companions = host.listAgentCompanions?.() ?? [];
  const canCreate = Boolean(host.saveAgent);
  const shared = { snapshot, host, onChanged, go };
  useEffect(() => { document.querySelector("[data-agents-console]")?.scrollIntoView?.({ block: "nearest" }); }, [route.screen]);

  const crumbs = (parent: "agents" | "sessions" | "environments", label: string) =>
    <nav aria-label="Breadcrumb" className="flex min-h-11 items-center gap-2 text-sm">
      <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => go(agentsHref.tab(parent))}>
        {AGENT_TABS.find(([id]) => id === parent)![1]}
      </button>
      <ChevronRight size={14} aria-hidden /><span className="min-w-0 truncate font-semibold">{label}</span>
    </nav>;

  let body: ReactNode;
  if (route.screen === "new") body = <>{crumbs("agents", "New agent")}
    <NewAgentScreen key={route.template ?? ""} {...shared} template={route.template} /></>;
  else if (route.screen === "agent") {
    const agent = snapshot.agents.find(item => item.id === route.id);
    body = <>{crumbs("agents", agent?.name ?? "Not found")}
      {agent ? <AgentScreen key={agent.id} {...shared} agent={agent} section={route.section} /> : <Empty>That agent was not found in this account.</Empty>}</>;
  } else if (route.screen === "session") body = <>{crumbs("sessions", route.id)}<SessionDetail key={route.id} host={host} id={route.id} /></>;
  else if (route.screen === "environment") {
    const agent = snapshot.agents.find(item => item.environment?.id === route.id);
    body = <>{crumbs("environments", agent ? agent.name : "Not found")}
      {agent ? <AgentEnvironmentForm key={agent.id} agent={agent} host={host} onChanged={onChanged} /> : <Empty>That environment was not found in this account.</Empty>}</>;
  } else body = <>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-xl font-semibold">Agents</h1>
      <button type="button" className={primaryClass} disabled={!canCreate} onClick={() => go(agentsHref.create())}><Plus size={16} /> Create agent</button>
    </header>
    <nav aria-label="Agent sections" className="flex gap-1 overflow-x-auto border-b border-border/70">
      {AGENT_TABS.map(([id, label]) => <button key={id} type="button" aria-current={route.tab === id ? "page" : undefined}
        onClick={() => go(agentsHref.tab(id))}
        className={"min-h-11 shrink-0 border-b-2 px-3 text-sm " + (route.tab === id ? "border-current font-medium" : "border-transparent text-muted-foreground")}>{label}</button>)}
    </nav>
    {snapshot.agentError && <p role="alert" className="text-sm text-[var(--settings-warning-ink)]">{snapshot.agentError}</p>}
    {route.tab === "agents" && <AgentRegistry agents={snapshot.agents} companions={companions} models={snapshot.models} canCreate={canCreate}
      onOpen={agent => go(agentsHref.agent(agent.id))} onCreate={() => go(agentsHref.create())} />}
    {route.tab === "templates" && <TemplateCatalog saved={snapshot.agentTemplates ?? []} canCreate={canCreate} onUse={key => go(agentsHref.create(key))} />}
    {route.tab === "sessions" && <SessionList host={host} page={route.page} limit={route.limit}
      onOpen={id => go(agentsHref.session(id))} onPage={page => go(agentsHref.tab("sessions", page, route.limit))} />}
    {route.tab === "environments" && <EnvironmentList agents={snapshot.agents} onOpen={id => go(agentsHref.environment(id))}
      onSetUp={agent => go(agentsHref.agent(agent.id, "computer"))} />}
    {route.tab === "vault" && <VaultList agents={snapshot.agents} host={host} onChanged={onChanged} />}
    {route.tab === "models" && models}
    {route.tab === "policy" && policy}
  </>;

  return <section data-agents-console className="space-y-5 py-2">{body}</section>;
}
