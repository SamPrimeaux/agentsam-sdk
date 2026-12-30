import type { SettingsUsage } from "../contracts/index";

/** Detailed usage analytics (OpenAI Analytics pattern): tokens, requests,
 * spend, limits, errors, cache. Renders only host-verified metrics;
 * empty means unavailable, never zero. */
const SLOTS = [
  { key: "tokens", label: "Total tokens", match: /token/i },
  { key: "requests", label: "Total requests", match: /request/i },
  { key: "spend", label: "Total spend", match: /spend|cost/i },
  { key: "limit", label: "Spend limit", match: /limit|cap/i },
  { key: "errors", label: "API errors", match: /error/i },
  { key: "cache", label: "Cache-read ratio", match: /cache/i },
] as const;

export function SettingsUsageAnalytics({ usage }: { usage: SettingsUsage[] }) {
  return <section aria-label="Usage analytics" className="space-y-3">
    <div><h2 className="text-sm font-semibold text-foreground">Usage analytics</h2>
      <p className="mt-1 text-xs text-muted-foreground">Measured model and tool usage. Estimates are separate from invoiced charges.</p></div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {SLOTS.map(slot => {
        const metric = usage.find(m => slot.match.test(m.label));
        return <div key={slot.key} className="rounded-lg border border-border p-4">
          <p className="text-xs text-muted-foreground">{slot.label}</p>
          <p className="mt-1 text-lg font-semibold text-foreground">{metric?.value ?? "Unavailable"}</p>
          <p className="mt-1 text-xs text-muted-foreground">{metric?.detail ?? "No verified measurement from this host yet."}</p>
        </div>;
      })}
    </div>
    {usage.length > 0 && <div className="overflow-hidden rounded-lg border border-border">
      <div className="border-b border-border px-4 py-3"><h3 className="text-sm font-semibold text-foreground">Detailed usage</h3></div>
      <ul className="divide-y divide-border/70">{usage.map(m => <li key={m.label} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <span className="text-xs font-medium text-foreground">{m.label}</span>
        <span className="text-xs text-muted-foreground">{m.detail}</span>
        <strong className="text-xs text-foreground">{m.value}</strong></li>)}</ul>
    </div>}
  </section>;
}
