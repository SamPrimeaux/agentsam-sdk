import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { Download, Mail, Plus, RefreshCw, Users } from "lucide-react";

export const Route = createFileRoute("/(apps)/admin/subscribers")({ component: SubscribersPage });

type Subscriber = {
  id: string; email: string; name: string | null; status: string; source: string;
  consent_at: number | null; consent_evidence: string; created_at: number;
};
type Overview = {
  subscribers: Subscriber[]; count: number; limit: number; offset: number;
  summary: Record<string, number>; series: { day: number; count: number }[];
};
const statuses = ["subscribed", "pending", "unsubscribed", "bounced", "complained"];
const date = (value: number | null) => value ? new Date(value * 1000).toLocaleDateString() : "—";
const input = "rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground";
const button = "inline-flex items-center justify-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50";
const primary = "inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50";

async function request(path: string, options?: RequestInit) {
  const response = await fetch("/api/newsletter/subscribers" + path, {
    credentials: "same-origin", ...options,
    headers: { "content-type": "application/json", ...options?.headers },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) throw new Error(body?.error || "Subscriber service unavailable");
  return body;
}

function SubscribersPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [days, setDays] = useState(30);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [evidence, setEvidence] = useState("");
  const [consent, setConsent] = useState(false);
  const [consentDate, setConsentDate] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ days: String(days), offset: String(offset), limit: "50" });
      if (query.trim()) params.set("q", query.trim());
      if (status) params.set("status", status);
      void request("?" + params, { signal: controller.signal }).then((result: Overview) => {
        if (!controller.signal.aborted) { setData(result); setError(""); }
      }).catch((cause: Error) => {
        if (!controller.signal.aborted) setError(cause.message);
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, query ? 200 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [days, query, status, offset, revision]);

  async function add(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await request("", { method: "POST", body: JSON.stringify({ email, name, consentEvidence: evidence, consentConfirmed: consent, consentAt: Math.floor(Date.parse(consentDate + "T00:00:00Z") / 1000) }) });
      setAdding(false); setEmail(""); setName(""); setEvidence(""); setConsent(false); setConsentDate("");
      setOffset(0); setRevision(n => n + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not add subscriber"); }
    finally { setBusy(false); }
  }

  async function unsubscribe(id: string) {
    if (!window.confirm("Record this subscriber as unsubscribed?")) return;
    setBusy(true);
    try {
      await request("/" + encodeURIComponent(id) + "/unsubscribe", { method: "POST" });
      setRevision(n => n + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update subscriber"); }
    finally { setBusy(false); }
  }

  async function exportCsv() {
    setBusy(true);
    try {
      const rows: Subscriber[] = [];
      let next = 0;
      for (;;) {
        const params = new URLSearchParams({ limit: "100", offset: String(next), days: String(days) });
        if (query.trim()) params.set("q", query.trim());
        if (status) params.set("status", status);
        const page: Overview = await request("?" + params);
        rows.push(...page.subscribers);
        next += page.subscribers.length;
        if (!page.subscribers.length || next >= page.count) break;
      }
      const cell = (value: unknown) => {
        let text = String(value ?? "");
        if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
        return '"' + text.replace(/"/g, '""') + '"';
      };
      const csv = [["Email", "Name", "Status", "Source", "Consent date", "Created"],
        ...rows.map(r => [r.email, r.name, r.status, r.source, date(r.consent_at), date(r.created_at)])]
        .map(row => row.map(cell).join(",")).join("\r\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a"); link.href = url; link.download = "newsletter-subscribers.csv"; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Export failed"); }
    finally { setBusy(false); }
  }

  const summary = data?.summary;
  const max = Math.max(1, ...(data?.series.map(point => point.count) || []));
  return <main className="mx-auto w-full max-w-[1440px] space-y-6 px-4 py-6 sm:px-8">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Growth / Audience</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-foreground">Subscribers</h1>
        <p className="mt-1 text-sm text-muted-foreground">Manage newsletter consent and understand audience growth.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={loading} onClick={() => setRevision(n => n + 1)}><RefreshCw size={16}/> Refresh</button>
        <button className={primary} onClick={() => setAdding(v => !v)}><Plus size={16}/> Record consent</button>
      </div>
    </header>

    {error && <div role="alert" className="rounded-xl border border-destructive/40 bg-card p-4 text-sm text-destructive">
      Could not complete the request. {error.replace(/_/g, " ")}.
      <button className="ml-3 underline" onClick={() => setRevision(n => n + 1)}>Retry</button>
    </div>}

    {adding && <form onSubmit={add} className="space-y-3 rounded-xl border border-border bg-card p-5">
      <h2 className="font-semibold">Record existing consent</h2>
      <p className="text-sm text-muted-foreground">Use this for people who have already agreed to receive your newsletter.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">Email<input className={input} type="email" required value={email} onChange={e => setEmail(e.target.value)}/></label>
        <label className="grid gap-1 text-sm">Name (optional)<input className={input} value={name} onChange={e => setName(e.target.value)}/></label>
      </div>
      <label className="grid gap-1 text-sm">Consent evidence<input className={input} required value={evidence} onChange={e => setEvidence(e.target.value)} placeholder="Signup form or consent record reference"/></label>
      <label className="grid gap-1 text-sm">Consent date<input className={input} type="date" required value={consentDate} onChange={e => setConsentDate(e.target.value)}/></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" required checked={consent} onChange={e => setConsent(e.target.checked)}/> I verified this person opted in.</label>
      <div className="flex gap-2"><button className={primary} disabled={busy || !consent}>Save record</button>
        <button type="button" className={button} onClick={() => setAdding(false)}>Cancel</button></div>
    </form>}

    <section aria-label="Audience summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {[["Confirmed subscribers", "subscribed"], ["Pending", "pending"], ["Unsubscribed", "unsubscribed"], ["Delivery issues", "issues"]].map(([label, key]) =>
        <div key={key} className="rounded-xl border border-border bg-card p-5">
          <p className="text-sm font-medium text-muted-foreground">{label}</p>
          <p className="mt-2 text-3xl font-semibold tracking-tight text-foreground">
            {summary ? (key === "issues" ? (summary.bounced || 0) + (summary.complained || 0) : summary[key] || 0).toLocaleString() : "—"}
          </p>
        </div>)}
    </section>

    <section className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="font-semibold">New audience records</h2><p className="text-sm text-muted-foreground">Records created per day, in UTC.</p></div>
        <div className="flex gap-1 rounded-lg bg-muted p-1" aria-label="Chart range">
          {[7, 30, 90].map(n => <button key={n} aria-pressed={days === n}
            className={"rounded-md px-3 py-1 text-sm " + (days === n ? "bg-card font-semibold" : "text-muted-foreground")}
            onClick={() => setDays(n)}>{n}d</button>)}
        </div>
      </div>
      {data ? <div className="mt-5 flex h-36 items-end gap-1 border-b border-border" role="img"
        aria-label={"New audience records over " + days + " days: " + data.series.reduce((sum, point) => sum + point.count, 0)}>
        {data.series.map(point => <div key={point.day} title={date(point.day) + ": " + point.count}
          className="min-w-0 flex-1 rounded-t bg-blue-500/80"
          style={{ height: point.count ? (point.count / max * 100) + "%" : "2px", opacity: point.count ? 1 : .2 }}/>)}
      </div> : <div className="mt-5 h-36 rounded-lg bg-muted/40" aria-label="Chart unavailable"/>}
      <p className="mt-2 text-xs text-muted-foreground">{data && data.series.every(p => !p.count) ? "No records in this period." : "Daily audience growth"}</p>
    </section>

    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2"><Users size={18}/><h2 className="font-semibold">Audience</h2></div>
          <button className={button} disabled={busy || !data?.count} onClick={() => void exportCsv()}><Download size={16}/> Export filtered CSV</button>
        </div>
        <div className="flex flex-wrap gap-2">
          <input className={input + " min-w-[180px] flex-1"} type="search" aria-label="Search subscribers" placeholder="Search name or email"
            value={query} onChange={e => { setQuery(e.target.value); setOffset(0); }}/>
          <select className={input} aria-label="Filter status" value={status} onChange={e => { setStatus(e.target.value); setOffset(0); }}>
            <option value="">All statuses</option>{statuses.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      </div>
      {loading && <p className="px-5 pb-3 text-sm text-muted-foreground" role="status">Loading audience…</p>}
      {data?.subscribers.length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead className="bg-muted text-xs uppercase tracking-wide text-muted-foreground"><tr>
          {["Contact", "Status", "Source", "Created", "Action"].map(h => <th key={h} className="px-5 py-3">{h}</th>)}
        </tr></thead>
        <tbody>{data.subscribers.map(row => <tr key={row.id} className="border-t border-border">
          <td className="px-5 py-3"><span className="font-medium">{row.name || row.email}</span>
            {row.name && <span className="block text-xs text-muted-foreground">{row.email}</span>}</td>
          <td className="px-5 py-3"><span className="rounded-full bg-muted px-2 py-1 text-xs capitalize">{row.status}</span></td>
          <td className="px-5 py-3">{row.source}</td><td className="px-5 py-3">{date(row.created_at)}</td>
          <td className="space-y-2 px-5 py-3">
            <details><summary className="cursor-pointer text-xs text-muted-foreground">Consent record</summary>
              <p className="mt-1 text-xs">{date(row.consent_at)} · {row.consent_evidence || "No evidence recorded"}</p>
            </details>
            {row.status === "subscribed" && <button className="text-xs underline" disabled={busy} onClick={() => void unsubscribe(row.id)}>Unsubscribe</button>}
          </td>
        </tr>)}</tbody>
      </table></div> : !loading && !error && <div className="flex flex-col items-center gap-2 border-t border-border px-5 py-12 text-center">
        <Mail size={24} className="text-muted-foreground"/><p className="font-medium">{query || status ? "No matching subscribers" : "Your audience is empty"}</p>
        <p className="text-sm text-muted-foreground">{query || status ? "Try another search or status." : "Record verified consent to start your audience."}</p>
      </div>}
      {data && <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3 text-sm text-muted-foreground">
        <span>{data.count ? data.offset + 1 : 0}–{Math.min(data.offset + data.limit, data.count)} of {data.count}</span>
        <div className="flex gap-2">
          <button className={button} disabled={loading || offset === 0} onClick={() => setOffset(n => Math.max(0, n - 50))}>Previous</button>
          <button className={button} disabled={loading || offset + 50 >= data.count} onClick={() => setOffset(n => n + 50)}>Next</button>
        </div>
      </footer>}
    </section>
  </main>;
}
