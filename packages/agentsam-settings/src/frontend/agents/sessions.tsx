import { useState } from "react";
import type { SettingsHost } from "../../contracts/index";
import { inputClass } from "./sections";
import { actionClass, Empty, Facts, LoadState, Row, Rows, SearchInput, useLoad, when } from "./ui";

const title = (status: string) => status.replace(/_/g, " ");

export function SessionList({ host, page, limit, onOpen, onPage }: {
  host: SettingsHost; page: number; limit: number; onOpen: (id: string) => void; onPage: (page: number) => void;
}) {
  const list = useLoad("sessions", host.listAgentSessions ? () => host.listAgentSessions!() : undefined);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  if (!host.listAgentSessions) return <Empty>This app does not record agent sessions.</Empty>;
  if (list.loading || list.error) return <LoadState {...list} />;
  const all = list.data ?? [];
  const needle = query.trim().toLowerCase();
  const matches = all.filter(s => (!status || s.status === status)
    && (!needle || [s.id, s.modelKey, s.surface, s.sourceClient].some(v => v?.toLowerCase().includes(needle))));
  const pages = Math.max(1, Math.ceil(matches.length / limit));
  const current = Math.min(page, pages);
  if (!all.length) return <Empty>No sessions yet. Runs appear here once an agent executes.</Empty>;
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2">
      <SearchInput label="Search sessions" value={query} onChange={setQuery} />
      <select aria-label="Filter by status" className={inputClass + " !w-auto"} value={status} onChange={event => setStatus(event.target.value)}>
        <option value="">All statuses</option>
        {[...new Set(all.map(s => s.status))].map(value => <option key={value} value={value}>{title(value)}</option>)}
      </select>
      <button type="button" className={actionClass} onClick={list.retry}>Refresh</button>
    </div>
    <Rows>{matches.slice((current - 1) * limit, current * limit).map(session =>
      <Row key={session.id} onOpen={() => onOpen(session.id)} label={"Open session " + session.id}>
        <span className="min-w-40 flex-1 truncate font-mono text-xs">{session.id}</span>
        <span className="text-xs text-muted-foreground">{session.modelKey || session.surface || "—"}</span>
        <span className="rounded-full border border-border px-2 py-0.5 text-xs capitalize">{title(session.status)}</span>
        <span className="text-xs text-muted-foreground">{when(session.startedAt ?? session.createdAt)}</span>
      </Row>)}</Rows>
    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <span>Page {current} of {pages} · newest {all.length} sessions</span>
      <span className="flex gap-2">
        <button type="button" className={actionClass} disabled={current <= 1} onClick={() => onPage(current - 1)}>Previous</button>
        <button type="button" className={actionClass} disabled={current >= pages} onClick={() => onPage(current + 1)}>Next</button>
      </span>
    </div>
  </div>;
}

export function SessionDetail({ host, id }: { host: SettingsHost; id: string }) {
  const session = useLoad("session:" + id, host.getAgentSession ? () => host.getAgentSession!(id) : undefined);
  const events = useLoad("events:" + id, host.listAgentSessionEvents ? () => host.listAgentSessionEvents!(id) : undefined);
  if (!host.getAgentSession) return <Empty>This app does not record agent sessions.</Empty>;
  if (session.loading || session.error || !session.data) return <LoadState {...session} />;
  const run = session.data;
  const tokens = (run.inputTokens || 0) + (run.outputTokens || 0);
  return <div className="space-y-5">
    <Facts items={[
      ["Session ID", <code key="id" className="text-xs">{run.id}</code>], ["Status", title(run.status)], ["Model", run.modelKey], ["Surface", run.surface],
      ["Started", when(run.startedAt ?? run.createdAt)], ["Completed", when(run.completedAt)], ["Turns", run.modelCallCount], ["Tool calls", run.toolCallCount],
      ["Tokens", tokens.toLocaleString()], ["Cost", "$" + (run.costUsd || 0).toFixed(2)],
    ]} />
    {run.errorMessage && <p role="alert" className="rounded-xl border border-border p-4 text-sm text-[var(--settings-danger-ink)]">{run.errorMessage}</p>}
    <h3 className="text-sm font-semibold">Execution trace</h3>
    {events.loading || events.error ? <LoadState {...events} />
      : events.data?.length ? <ol className="divide-y divide-border/70 rounded-2xl border border-border/70">
        {events.data.map(event => <li key={event.id} className="px-4 py-3 text-sm">
          <div className="flex flex-wrap justify-between gap-2">
            <span className="font-medium">{event.label || event.eventType}</span>
            <span className="text-xs text-muted-foreground">{event.eventType} · {when(event.createdAt)}</span>
          </div>
          {event.detail && <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted-foreground">{event.detail}</p>}
        </li>)}
      </ol> : <Empty>No events were recorded for this session.</Empty>}
  </div>;
}
