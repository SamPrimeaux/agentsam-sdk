import { useCallback, useEffect, useState } from "react";
import { fetchWithPasskey, passkeyForChange } from "@/lib/security/passkeys";

const API = "/api/operations/webhooks/stripe-billing";
type State = {
  configured: boolean;
  phase: "unmanaged" | "creating" | "awaiting_delivery" | "verified" | "ready";
  endpointId?: string;
  pendingEndpointId?: string | null;
  livemode?: boolean;
  verifiedAt?: number | null;
  vaultBacked?: boolean;
  credentialMissing?: boolean;
  credentials?: Array<{ id: string; label: string }>;
};
const labels = {
  unmanaged: "Legacy webhook",
  creating: "Replacement creation in progress",
  awaiting_delivery: "Awaiting verified Stripe delivery",
  verified: "Replacement verified",
  ready: "Ready",
};
const errors: Record<string,string> = {
  existing_endpoint_and_vault_key_required: "Select a Stripe restricted key from Vault and enter the existing endpoint ID.",
  stripe_endpoint_mismatch: "The endpoint, event subscriptions, or Stripe environment did not match. No old endpoint was disabled.",
  rotation_reconciliation_required: "Creation could not be reconciled within the retry window. Inspect Stripe Workbench before proceeding.",
  verified_replacement_and_confirmation_required: "A successful signed delivery through the replacement is required before disabling the previous endpoint.",
  rotation_conflict: "Another operation changed this webhook. Refresh to reconcile.",
  stripe_billing_operation_failed: "Stripe or Vault rejected the operation. Verify the restricted key permits account read and webhook management, and matches the billing Stripe account.",
};
const button = "rounded-md border border-border px-3 py-2 text-xs font-medium hover:bg-muted disabled:opacity-50";
const input = "w-full rounded-md border border-border bg-background px-3 py-2 text-sm";
export function StripeBillingWebhookCard() {
  const [state,setState] = useState<State | null>(null);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [endpointId,setEndpointId] = useState("");
  const [credentialId,setCredentialId] = useState("");
  const [confirm,setConfirm] = useState(false);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(API,{credentials:"same-origin",signal});
    if (response.status === 403 || response.status === 401) { setState(null); return; }
    if (!response.ok) throw new Error("Unable to read platform billing webhook status.");
    setState(await response.json() as State);
  },[]);
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal).catch(() => {});
    return () => controller.abort();
  },[refresh]);
  async function mutate(action: "rotate" | "finalize") {
    if (busy || !state) return;
    setBusy(true); setError("");
    try {
      const body = action === "rotate" ? {endpointId,credentialId} : {confirm,pendingEndpointId:state.pendingEndpointId};
      const response = await fetchWithPasskey(API+"/"+action,{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"}}, body, name => passkeyForChange(name ?? ""));
      const result = await response.json().catch(() => ({}));
      await refresh();
      if (!response.ok) throw new Error(errors[result.error] || "The operation did not complete. Refresh and inspect the current status before retrying.");
      setConfirm(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The operation did not complete."); }
    finally { setBusy(false); }
  }
  if (!state) return null;
  return (
    <section className="mt-4 space-y-3 rounded-lg border border-border bg-card p-4" aria-label="Platform Stripe billing webhook">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Platform Stripe billing webhook</h2>
          <p className="mt-1 text-xs text-muted-foreground">{labels[state.phase]}{state.configured ? state.livemode ? " · Live" : " · Test" : ""}{state.vaultBacked ? " · Vault-backed" : ""}</p>
        </div>
        <button type="button" className={button} disabled={busy} onClick={() => { setError(""); void refresh().catch(e => setError(e.message)); }}>Refresh status</button>
      </div>
      {state.endpointId && <p className="break-all text-xs text-muted-foreground">Current endpoint: {state.endpointId}</p>}
      {state.credentialMissing && <p role="alert" className="text-xs text-destructive">The managed signing credential is missing. The retired legacy secret will not be accepted. Rotate to recover.</p>}
      {state.pendingEndpointId && <p className="break-all text-xs text-muted-foreground">Replacement: {state.pendingEndpointId}</p>}
      {state.phase === "unmanaged" && <>
        <p className="text-xs text-muted-foreground">Use the existing billing endpoint from Stripe Workbench and a restricted Stripe API key saved in this account’s Vault with account read and webhook endpoint read/write permissions. No secret is displayed.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium">Existing endpoint ID<input className={input} value={endpointId} onChange={e=>setEndpointId(e.target.value)} placeholder="we_…" /></label>
          <label className="space-y-1 text-xs font-medium">Vault credential<select className={input} value={credentialId} onChange={e=>setCredentialId(e.target.value)}><option value="">Select Stripe key</option>{state.credentials?.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        </div>
      </>}
      {state.phase === "awaiting_delivery" && <p className="text-xs text-muted-foreground">Send a genuine delivery from Stripe to the replacement, then refresh. The previous endpoint remains enabled.</p>}
      {state.phase === "verified" && <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)} />I checked Stripe Workbench for unresolved deliveries on the previous endpoint. Disable it and stop accepting its signing secret.</label>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {(["unmanaged","creating","ready"] as string[]).includes(state.phase) &&
        <button type="button" className={button} disabled={busy || (state.phase==="unmanaged" && (!credentialId || !/^we_[A-Za-z0-9]+$/.test(endpointId)))} onClick={()=>void mutate("rotate")}>{busy?"Working…":state.phase==="creating"?"Resume rotation":"Rotate signing secret"}</button>}
      {state.phase==="verified" && <button type="button" className={button} disabled={busy || !confirm} onClick={()=>void mutate("finalize")}>{busy?"Working…":"Complete rotation"}</button>}
    </section>
  );
}
