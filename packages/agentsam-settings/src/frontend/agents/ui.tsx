import { useEffect, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { inputClass } from "./sections";

export function SearchInput({ label, value, onChange }: { label: string; value: string; onChange: (next: string) => void }) {
  return <label className="relative block min-w-0 flex-1">
    <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
    <input type="search" aria-label={label} placeholder={label} value={value}
      onChange={event => onChange(event.target.value)} className={inputClass + " pl-9"} />
  </label>;
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="space-y-4 rounded-2xl border border-dashed border-border/70 px-5 py-12 text-center text-sm text-muted-foreground">
    <p>{children}</p>{action}
  </div>;
}

export function Rows({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-border/70 overflow-hidden rounded-2xl border border-border/70">{children}</ul>;
}

export function Row({ onOpen, label, children }: { onOpen: () => void; label: string; children: ReactNode }) {
  return <li><button type="button" onClick={onOpen} aria-label={label}
    className="flex min-h-14 w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left text-sm hover:bg-muted">{children}</button></li>;
}

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return <dl className="grid gap-4 rounded-2xl border border-border/70 p-5 sm:grid-cols-2 lg:grid-cols-4">
    {items.map(([label, value]) => <div key={label} className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-words text-sm">{value ?? "—"}</dd>
    </div>)}
  </dl>;
}

export const primaryClass = "agent-profile-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold disabled:opacity-40";
export const actionClass = "agent-profile-action min-h-11 rounded-full border border-border px-5 text-sm disabled:opacity-40";

/** Loads once per key and keeps failures inline so the rest of the page stays usable. */
export function useLoad<T>(key: string, load: (() => Promise<T>) | undefined) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: Boolean(load) });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    if (!load) { setState({ loading: false }); return; }
    setState({ loading: true });
    load().then(data => { if (live) setState({ data, loading: false }); })
      .catch(cause => { if (live) setState({ loading: false, error: cause instanceof Error ? cause.message : "Could not load." }); });
    return () => { live = false; };
  }, [key, attempt]);
  return { ...state, retry: () => setAttempt(n => n + 1) };
}

export function LoadState({ loading, error, retry }: { loading: boolean; error?: string; retry: () => void }) {
  if (loading) return <p role="status" className="py-8 text-center text-sm text-muted-foreground">Loading…</p>;
  if (!error) return null;
  return <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4 text-sm">
    <span>{error}</span><button type="button" className={actionClass} onClick={retry}>Try again</button>
  </div>;
}

export const when = (value?: number | string | null) => {
  if (value === undefined || value === null || value === "") return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};
