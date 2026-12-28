import { useEffect, useState } from "react";
import { CreditCard, RefreshCw, ReceiptText } from "lucide-react";
import type { SettingsBillingSnapshot, SettingsHost } from "../contracts/index";
import { BILLING_NOT_CONFIGURED, safeBillingUrl } from "../contracts/billing";
import { settingsReadWithTimeout } from "./snapshot-timeout";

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
  unix == null ? "Not reported" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(unix * 1000));
const button = "inline-flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 text-sm font-medium hover:bg-muted disabled:opacity-60";

/** Presentation only. Host owns authenticated reads and creating provider sessions. */
export function SettingsBillingPanel({ host }: { host: SettingsHost }) {
  const [result, setResult] = useState<{ host: SettingsHost; data: SettingsBillingSnapshot } | null>(null);
  const [error, setError] = useState<{ host: SettingsHost; message: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [opening, setOpening] = useState(false);
  const data = !host.readBilling ? BILLING_NOT_CONFIGURED : result?.host === host ? result.data : null;
  const message = error?.host === host ? error.message : null;
  const loading = !data && !message;
  useEffect(() => {
    if (!host.readBilling) return;
    let active = true;
    setResult(null);
    setError(null);
    void settingsReadWithTimeout(() => host.readBilling!()).then(data => {
      if (active) setResult({ host, data });
    }).catch(() => {
      if (active) setError({ host, message: "Billing records could not be retrieved. Try refreshing." });
    });
    return () => { active = false; };
  }, [host, refresh]);
  function reload() {
    setResult(null);
    setError(null);
    setRefresh(value => value + 1);
  }

  async function openPortal() {
    if (!host.openBillingPortal || opening || data?.state !== "ready") return;
    setOpening(true);
    setError(null);
    try { await host.openBillingPortal(); }
    catch { setError({ host, message: "Could not open payment management. No billing changes were made. Try again." }); }
    finally { setOpening(false); }
  }

  return <section className="min-w-0 space-y-4" aria-label="Account billing">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-base font-semibold text-foreground">Billing &amp; invoices</h2>
        <p className="mt-1 text-sm leading-5 text-muted-foreground">Verified account charges, plan and payment records.</p>
      </div>
      {host.readBilling && <button type="button" className={button} disabled={loading} onClick={reload}>
        <RefreshCw className="size-4" aria-hidden="true" />{loading ? "Checking…" : "Refresh billing"}
      </button>}
    </header>
    {message && data && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-foreground">{message}</p>}
    {loading ? <div role="status" className="rounded-xl border border-border bg-card p-4">
      <p className="text-sm font-medium">Checking billing records…</p>
      <div aria-hidden="true" className="mt-4 space-y-3"><div className="h-5 w-2/3 animate-pulse rounded bg-muted" /><div className="h-5 w-1/2 animate-pulse rounded bg-muted" /></div>
    </div> : !data || data.state !== "ready" ? <div role={data?.state === "not_configured" ? "status" : "alert"} className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <CreditCard aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">{data?.state === "not_configured" ? "Billing not configured" : "Billing unavailable"}</p>
          <p className="mt-2 text-sm leading-5 text-muted-foreground">{message || data?.message || "No verified billing provider records are available."}</p>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">No billed amount or active subscription can be inferred from usage records.</p>
        </div>
      </div>
      {host.readBilling && <button type="button" className={button + " mt-4"} onClick={reload}>Retry billing</button>}
    </div> : <>
      <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-muted-foreground">Current plan</p>
            <h3 className="mt-1 break-words text-xl font-semibold text-foreground">{data.plan?.name || "No active plan on record"}</h3>
            {data.plan ? <dl className="mt-3 text-sm leading-6 text-muted-foreground">
              <div><dt className="inline">Status: </dt><dd className="inline break-words text-foreground">{data.plan.status}</dd></div>
              <div><dt className="inline">Renewal: </dt><dd className="inline text-foreground">{day(data.plan.periodEnd)}</dd></div>
            </dl> : <p className="mt-2 text-sm text-muted-foreground">No recurring subscription has been reported.</p>}
          </div>
          {data.plan?.amountMinor != null && <div className="min-w-0">
            <strong className="break-words text-xl tabular-nums text-foreground">{money(data.plan.amountMinor, data.plan.currency || data.currency)}</strong>
            <p className="text-sm text-muted-foreground">{data.plan.interval || "Billing interval unavailable"}</p>
          </div>}
        </div>
        {data.plan && host.openBillingPortal && <button type="button" onClick={openPortal} disabled={opening} className={button + " mt-4"}>
          {opening ? "Opening…" : "Manage billing"}
        </button>}
      </div>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <ReceiptText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><h3 className="text-sm font-semibold text-foreground">Invoice history</h3>
        </div>
        {data.invoices.length ? <ul className="divide-y divide-border/70">
          {data.invoices.map(invoice => <li key={invoice.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="break-all text-sm font-medium text-foreground">{invoice.id}</p>
              <p className="mt-1 break-words text-xs text-muted-foreground">{invoice.status} · {day(invoice.periodEnd)}</p>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <span className="break-words text-sm text-foreground">{money(invoice.amountPaidMinor, invoice.currency || data.currency)}{invoice.amountPaidMinor !== null && (invoice.currency || data.currency) ? " paid" : ""}</span>
              {safeBillingUrl(invoice.hostedUrl) && <a href={safeBillingUrl(invoice.hostedUrl)!} target="_blank" rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center text-sm underline underline-offset-4 text-foreground">View invoice</a>}
              {safeBillingUrl(invoice.pdfUrl) && <a href={safeBillingUrl(invoice.pdfUrl)!} target="_blank" rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center text-sm underline underline-offset-4 text-foreground">PDF</a>}
            </div>
          </li>)}
        </ul> : <p className="px-4 py-5 text-sm text-muted-foreground">No invoices have been reported for this billing account.</p>}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">Status comes from the billing provider. An authorization redirect alone does not establish payment.</p>
    </>}
  </section>;
}
