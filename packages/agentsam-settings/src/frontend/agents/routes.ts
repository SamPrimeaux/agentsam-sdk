/** The Agents URL contract. Tabs keep navigation state; path segments identify resources. */
export const AGENT_TABS = [
  ["agents", "Agents"], ["templates", "Templates"], ["sessions", "Sessions"], ["environments", "Environments"],
  ["vault", "Vault"], ["models", "Models"], ["policy", "Policy"],
] as const;
export type AgentsTab = (typeof AGENT_TABS)[number][0];

export type AgentsRoute =
  | { screen: "tab"; tab: AgentsTab; page: number; limit: number }
  | { screen: "new"; template: string | null }
  | { screen: "agent"; id: string; section: string | null }
  | { screen: "session"; id: string }
  | { screen: "environment"; id: string };

export const AGENTS_BASE = "/admin/settings/agents";
const LEGACY_VIEWS: Record<string, AgentsTab> = { cloud: "environments", models: "models", policy: "policy" };

const positive = (value: string | null, fallback: number, max: number) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
};
const decode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };

export function parseAgentsHref(href: string): AgentsRoute {
  const url = new URL(href, "http://local");
  const parts = url.pathname.split("/").filter(Boolean);
  const [first, second] = parts.slice(parts.indexOf("agents") + 1).map(decode);
  const query = url.searchParams;
  if (first === "new") return { screen: "new", template: query.get("template") };
  if (first === "sessions" && second) return { screen: "session", id: second };
  if (first === "environments" && second) return { screen: "environment", id: second };
  if (first && first !== "sessions" && first !== "environments") return { screen: "agent", id: first, section: query.get("section") };
  const wanted = first || query.get("tab") || LEGACY_VIEWS[query.get("view") || ""];
  return {
    screen: "tab", tab: AGENT_TABS.find(([id]) => id === wanted)?.[0] ?? "agents",
    page: positive(query.get("page"), 1, 10_000), limit: positive(query.get("limit"), 25, 100),
  };
}

export const agentsHref = {
  tab: (tab: AgentsTab, page?: number, limit = 25) => tab === "agents" ? AGENTS_BASE
    : `${AGENTS_BASE}?tab=${tab}` + (page ? `&page=${page}&limit=${limit}` : ""),
  create: (template?: string) => `${AGENTS_BASE}/new` + (template ? `?template=${encodeURIComponent(template)}` : ""),
  agent: (id: string, section?: string) => `${AGENTS_BASE}/${encodeURIComponent(id)}` + (section ? `?section=${section}` : ""),
  session: (id: string) => `${AGENTS_BASE}/sessions/${encodeURIComponent(id)}`,
  environment: (id: string) => `${AGENTS_BASE}/environments/${encodeURIComponent(id)}`,
};
