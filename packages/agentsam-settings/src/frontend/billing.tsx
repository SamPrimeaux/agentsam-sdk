import { useEffect, useState } from "react";
import type { SettingsBillingSnapshot, SettingsHost } from "../contracts/index";
import type { SettingsCredits, SettingsSubscriptionCatalog } from "../contracts/billing";
import { safeBillingUrl } from "../contracts/billing";

/** Do not invent USD when the billing provider omitted currency. */
const money = (minor: number | null | undefined, currency: string | null) => {
  if (minor == null || !currency) return "Amount unavailable";
  try {
    const formatter = new Intl.NumberFormat(undefined, { style: "currency", currency });
    const decimalPlaces = formatter.resolvedOptions().maximumFractionDigits ?? 2;
    return formatter.format(minor / (10 ** decimalPlaces));
  } catch { return "Amount unavailable"; }
};
const day = (unix: number | null | undefined) =>
  unix == null ? "—" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(unix * 1000));

/** Presentation only. Host owns authenticated reads and creating provider sessions. */
export function SettingsBillingPanel({ host }: { host: SettingsHost }) {
  const [data, setData] = useState<SettingsBillingSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    if (!host.readBilling) {
      setData({ state: "not_configured", plan: null, invoices: [], currency: null,
        source: null, updatedAt: null, message: "This host has not enabled billing." });
      return;
    }
    let cancelled = false;
    setError(null);
    host.readBilling().then(result => { if (!cancelled) setData(result); })
      .catch(() => { if (!cancelled) { setData(null); setError("Billing records could not be retrieved."); } });
    return () => { cancelled = true; };
  }, [host, refresh]);

  async function openPortal() {
    if (!host.openBillingPortal || opening) return;
    setOpening(true);
    setError(null);
    try { await host.openBillingPortal(); }
    catch { setError("Could not open payment management. No billing changes were made."); }
    finally { setOpening(false); }
  }

  return <section className="space-y-4" aria-label="Account billing">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-sm font-semibold text-foreground">Billing & invoices</h2>
        <p className="mt-1 text-xs text-muted-foreground">Verified account charges and payment records. Not estimated model costs.</p></div>
      <button type="button" className="min-h-11 rounded-md border border-border px-3 text-xs font-medium text-foreground"
        onClick={() => { setData(null); setRefresh(value => value + 1); }} disabled={!host.readBilling}>
        Refresh
      </button>
    </div>
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-xs text-foreground">{error}</p>}
    {!data ? <p role="status" className="py-6 text-sm text-muted-foreground">{error ? "No verified billing data is available." : "Checking billing records…"}</p> :
      data.state !== "ready" ? <div className="rounded-lg border border-border p-4">
        <p className="text-sm font-semibold text-foreground">Billing not available</p>
        <p className="mt-2 text-xs leading-5 text-muted-foreground">{data.message || "No verified billing service is connected."}</p>
      </div> :
      <>
        <div className="rounded-lg border border-border p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Current plan</p>
              <h3 className="mt-1 text-lg font-semibold text-foreground">{data.plan?.name || "No active plan on record"}</h3>
              <p className="mt-2 text-xs text-muted-foreground">
                {data.plan ? `Status: ${data.plan.status} · Renewal: ${day(data.plan.periodEnd)}` : "No recurring subscription has been recorded."}
              </p>
            </div>
            {data.plan?.amountMinor != null && <div className="text-left sm:text-right">
              <strong className="text-lg text-foreground">{money(data.plan.amountMinor, data.plan.currency || data.currency)}</strong>
              <p className="text-xs text-muted-foreground">{data.plan.interval || "Billing interval unavailable"}</p>
            </div>}
          </div>
          {data.plan && host.openBillingPortal && <button type="button" onClick={openPortal} disabled={opening}
            className="mt-4 min-h-11 w-full rounded-md border border-border px-4 text-sm font-medium text-foreground sm:w-auto">
            {opening ? "Opening…" : "Manage billing"}
          </button>}
        </div>
        <div className="overflow-hidden rounded-lg border border-border">
          <div className="border-b border-border px-4 py-3"><h3 className="text-sm font-semibold text-foreground">Invoice history</h3></div>
          {data.invoices.length ? <ul className="divide-y divide-border/70">
            {data.invoices.map(invoice => <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground">{invoice.id}</p>
                <p className="mt-1 text-xs text-muted-foreground">{invoice.status} · {day(invoice.periodEnd)}</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs text-foreground">{money(invoice.amountPaidMinor, invoice.currency || data.currency)}{invoice.amountPaidMinor !== null ? " paid" : ""}</span>
                {safeBillingUrl(invoice.hostedUrl) && <a href={safeBillingUrl(invoice.hostedUrl)!} target="_blank" rel="noopener noreferrer"
                  className="min-h-11 content-center text-xs underline underline-offset-4 text-foreground">View invoice</a>}
                {safeBillingUrl(invoice.pdfUrl) && <a href={safeBillingUrl(invoice.pdfUrl)!} target="_blank" rel="noopener noreferrer"
                  className="min-h-11 content-center text-xs underline underline-offset-4 text-foreground">PDF</a>}
              </div>
            </li>)}
          </ul> : <p className="px-4 py-6 text-sm text-muted-foreground">No invoices have been reported for this billing account.</p>}
        </div>
        <p className="text-xs leading-5 text-muted-foreground">Invoice status comes from the billing provider. An authorization redirect alone does not mean payment succeeded.</p>
      </>
    }
  </section>;
}

import { useState as usePlanState } from "react";
import { AGENTSAM_TOKEN_TOPUPS } from "../contracts/plans";

/** Display only verified, current provider offers; the host creates Checkout. */
export function SettingsPlansPanel({ host }: { host?: SettingsHost }) {
  const [catalog, setCatalog] = useState<SettingsSubscriptionCatalog | null>(null);
  const [selected, setSelected] = usePlanState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(host?.readSubscriptionCatalog));
  const [refresh,setRefresh] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setCatalog(null); setLoading(Boolean(host?.readSubscriptionCatalog));
    host?.readSubscriptionCatalog?.().then(value => {
      if (!cancelled) {setCatalog(value);setSelected(value.plans[0]?.id || "");}
    }).catch(() => {if (!cancelled) setCatalog(null);}).finally(() => {if (!cancelled) setLoading(false);});
    return () => {cancelled = true;};
  }, [host,refresh]);
  const plan = catalog?.plans.find(p => p.id===selected);
  const canBuy = Boolean(catalog?.checkoutEnabled && host?.startSubscriptionCheckout && plan);
  async function start() {
    if (busy || !plan || !canBuy) return;
    setBusy(true);setError(null);
    try {await host!.startSubscriptionCheckout!(plan.id,plan.quote);}
    catch {setError("Checkout could not be opened. Refresh plans or manage an existing subscription.");setRefresh(v=>v+1);}
    finally {setBusy(false);}
  }
  async function manage() {
    if (busy || !host?.openBillingPortal) return;
    setBusy(true);setError(null);
    try {await host.openBillingPortal();}
    catch {setError("Could not open billing management. Try again.");}
    finally {setBusy(false);}
  }
  return <section aria-label="AgentSam plans" className="space-y-4">
    <div><h2 className="text-sm font-semibold text-foreground">Plans</h2>
      <p className="mt-1 text-xs text-muted-foreground">Platform subscriptions and AI usage are billed separately.</p></div>
    {loading ? <p role="status" className="text-xs text-muted-foreground">Checking current offers…</p> :
      !catalog ? <div className="rounded-lg border border-border p-4"><p className="text-sm">Subscription checkout is not available.</p>
        {host?.readSubscriptionCatalog && <button type="button" onClick={()=>setRefresh(v=>v+1)} className="mt-2 text-xs underline">Refresh offers</button>}</div> :
      <>
        {catalog.mode==="test" && <p className="text-xs text-muted-foreground">Stripe sandbox — no real payment.</p>}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" role="radiogroup" aria-label="Choose a plan">
          {catalog.plans.map(p => <button key={p.id} type="button" role="radio" aria-checked={selected===p.id} disabled={busy}
            onClick={()=>setSelected(p.id)} className={`rounded-lg border p-4 text-left ${selected===p.id?"border-foreground":"border-border"}`}>
            <span className="flex items-baseline justify-between gap-2"><strong className="text-sm">{p.name}</strong><span className="text-sm">{money(p.amountCents,p.currency)}/month</span></span>
            {p.description && <span className="mt-2 block text-xs text-muted-foreground">{p.description}</span>}
            {p.trialDays>0 && <span className="mt-2 block text-xs">{p.trialDays}-day trial</span>}
            {p.intro && <span className="mt-1 block text-xs">{money(p.intro.amountCents,p.currency)}/month for {p.intro.months} months, then {money(p.amountCents,p.currency)}/month</span>}
          </button>)}
        </div>
        {catalog.manageExisting ? <button type="button" disabled={busy || !host?.openBillingPortal} onClick={manage} className="min-h-11 rounded-md border border-border px-4 text-sm">Manage existing subscription</button> :
          <button type="button" disabled={!canBuy || busy} onClick={start} className="min-h-11 rounded-md bg-foreground px-4 text-sm font-medium text-background disabled:opacity-50">{busy?"Opening…":"Continue to checkout"}</button>}
      </>}
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-xs">{error}</p>}
    <SettingsCreditsPanel host={host}/>
  </section>;
}

/** One-time AI credit packs. The host verifies the price and grants credits after payment. */
export function SettingsCreditsPanel({ host }: { host?: SettingsHost }) {
  const [topup, setTopup] = usePlanState<string>("topup-20");
  const [credits, setCredits] = useState<SettingsCredits | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appCode, setAppCode] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    host?.readCredits?.().then(result => { if (!cancelled) setCredits(result); })
      .catch(() => { if (!cancelled) setCredits(null); });
    return () => { cancelled = true; };
  }, [host]);
  const canBuy = Boolean(credits?.checkoutEnabled && host?.buyCredits);

  async function run(work: () => Promise<void>, failure: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await work(); }
    catch { setError(failure); }
    finally { setBusy(false); }
  }

  return <div className="space-y-3">
    <div><h3 className="text-sm font-semibold text-foreground">Buy additional AI usage</h3>
      <p className="mt-1 text-xs text-muted-foreground">A license for additional AI usage. Not money, stored value, or a gift card.</p>
      {credits && <p className="mt-1 text-xs text-foreground">{credits.credits.toLocaleString()} credits available</p>}
    </div>
    <div className="grid gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Choose a top-up">
      {AGENTSAM_TOKEN_TOPUPS.map(t => <button key={t.id} type="button" role="radio" aria-checked={topup === t.id}
        onClick={() => setTopup(t.id)} className={`rounded-lg border p-3 text-left ${topup === t.id ? "border-foreground" : "border-border"}`}>
        <strong className="text-sm text-foreground">${t.usd}</strong>
        <span className="block text-xs text-muted-foreground">{t.label}</span></button>)}
    </div>
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-xs text-foreground">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={!canBuy || busy}
        onClick={() => run(() => host!.buyCredits!(topup), "Checkout could not be opened. You have not been charged.")}
        className="min-h-11 rounded-md bg-foreground px-4 text-sm font-medium text-background disabled:opacity-50">
        {canBuy ? "Buy credits" : "Credit checkout is not available yet"}
      </button>
      {credits?.appLinkingEnabled && host?.createStripeAppCode && <button type="button" disabled={busy}
        onClick={() => run(async () => setAppCode((await host.createStripeAppCode!()).code), "Could not create a code. Try again.")}
        className="min-h-11 rounded-md border border-border px-4 text-sm font-medium text-foreground">
        Create Stripe app code
      </button>}
    </div>
    {appCode && <div className="rounded-lg border border-border p-3">
      <p className="text-xs text-muted-foreground">Paste this into the AgentSam tab of the Stripe app within 10 minutes. It works once, and lets that Stripe account use your credits.</p>
      <code className="mt-2 block select-all break-all text-xs text-foreground">{appCode}</code>
    </div>}
  </div>;
}
