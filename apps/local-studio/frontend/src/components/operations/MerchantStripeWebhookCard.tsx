import { useState } from "react";
import { fetchWithPasskey, passkeyForChange } from "@/lib/security/passkeys";

type Action = "provision" | "adopt" | "rotate" | "finalize" | "pause" | "resume" | "retire" | "update-events";
type Status = {
  managed: boolean; secretConfigured: boolean; lastVerifiedAt: number | null; endpointId: string | null;
  pendingEndpointId: string | null; stripeAccount: string | null; livemode: boolean | null;
  status: string; phase: string; events: string[]; credentials: Array<{id:string;label:string}>;
  controlAction: Action | null; targetEvents: string[] | null;
};
const button="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50";
const input="w-full rounded-md border border-border bg-background px-3 py-2 text-xs";
const defaults=["checkout.session.completed","payment_intent.succeeded","invoice.paid","invoice.payment_failed","customer.subscription.created","customer.subscription.updated","customer.subscription.deleted","charge.refunded","charge.dispute.created","charge.dispute.closed"];
const phases: Record<string,string> = {unmanaged:"Not managed",creating:"Provisioning",creating_replacement:"Creating replacement",awaiting_delivery:"Awaiting signed delivery",awaiting_replacement_delivery:"Awaiting replacement delivery",verified:"Replacement verified",updating:"Provider update in progress",ready:"Managed"};
const errorLabels: Record<string,string> = {
  restricted_stripe_key_required:"Select a restricted Stripe API key saved in your account’s Vault.",
  stripe_credential_required:"Select a Stripe credential from Vault.",
  stripe_account_mismatch:"The stored credential no longer belongs to the same Stripe account or environment.",
  stripe_endpoint_mismatch:"Stripe endpoint identity, URL, environment or subscribed events do not match this receiver.",
  stripe_events_required:"Select one or more specific Stripe event types.",
  stripe_verified_manual_endpoint_required:"Verify an actual delivery through the existing manual receiver before adopting its Stripe endpoint.",
  stripe_existing_endpoint_requires_adoption:"This receiver already has a signing credential. Adopt the existing verified endpoint instead.",
  rotation_conflict:"Another operation changed this receiver. Refresh and retry.",
  rotation_reconciliation_required:"The provider retry window has expired. Inspect the Stripe Workbench before retrying.",
  stripe_retirement_confirmation_required:"Confirm endpoint retirement first.",
  stripe_receiver_not_active:"Verify a signed delivery and resume the receiver before rotating.",
  webhook_secret_store_failed:"Stripe created an endpoint, but Vault did not verify its secret. Resume the same operation to recover safely.",
  stripe_operation_in_progress:"Complete the pending provider operation first.",
  stripe_webhook_operation_failed:"Stripe or Vault did not complete the operation. Check credential permissions and refresh.",
  verified_replacement_and_confirmation_required:"A real signed replacement delivery and confirmation are required.",
};
export function MerchantStripeWebhookCard({webhookId,onChanged}:{webhookId:string;onChanged:()=>void}) {
  const api="/api/operations/webhooks/"+encodeURIComponent(webhookId)+"/stripe";
  const [open,setOpen]=useState(false),[state,setState]=useState<Status|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [credentialId,setCredentialId]=useState(""),[endpointId,setEndpointId]=useState("");
  const [events,setEvents]=useState(""),[confirmed,setConfirmed]=useState(false);
  async function refresh() {
    const response=await fetch(api,{credentials:"same-origin",signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw new Error(response.status===403?"Only account owners and admins can manage Stripe endpoints.":"Unable to read Stripe management status.");
    const next=await response.json() as Status;
    setState(next);setEvents((next.targetEvents || (next.events.length?next.events:defaults)).join(", "));
    return next;
  }
  async function inspect() {
    setOpen(true);setBusy(true);setError("");
    try{await refresh();}catch(cause){setError(cause instanceof Error?cause.message:"Unable to read Stripe status.");}finally{setBusy(false);}
  }
  async function mutate(action:Action) {
    if(!state||busy)return;
    setBusy(true);setError("");
    try {
      const body={credentialId,endpointId,events:events.split(",").map(event=>event.trim()).filter(Boolean),
        confirm:confirmed,pendingEndpointId:state.pendingEndpointId};
      const response=await fetchWithPasskey(api+"/"+action,{method:"POST",credentials:"same-origin",
        headers:{"content-type":"application/json"}},body,name=>passkeyForChange(name??""));
      const result=await response.json().catch(()=>({}));
      if(response.ok){setState(result as Status);setEvents(((result as Status).targetEvents || (result as Status).events || []).join(", "));setConfirmed(false);onChanged();}
      else {await refresh().catch(()=>{});onChanged();throw new Error(errorLabels[result.error] || "The operation did not complete. Refresh and inspect the current state before retrying.");}
    }catch(cause){setError(cause instanceof Error?cause.message:"The operation did not complete.");}
    finally{setBusy(false);}
  }
  if(!open)return <button type="button" className={button} onClick={()=>void inspect()}>Manage with Stripe</button>;
  const managed=state?.managed===true;
  const idle=state?.phase==="ready" || state?.phase==="awaiting_delivery";
  const eventInput=<label className="space-y-1 text-xs font-medium">Subscribed events (comma-separated)
    <textarea className={input} rows={3} value={events} onChange={event=>setEvents(event.target.value)} disabled={busy || !!state?.controlAction} /></label>;
  return <section className="mt-1 space-y-3 rounded-lg border border-border bg-background p-3" aria-label="Stripe receiver management">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h3 className="text-xs font-semibold">Stripe endpoint management</h3>
        <p className="text-xs text-muted-foreground">{state?phases[state.phase]||state.phase:"Account-scoped receiver"}{state?.stripeAccount?(" · "+state.stripeAccount):""}{state?.livemode==null?"":state.livemode?" · Live":" · Test"}</p>
      </div>
      <div className="flex gap-2"><button type="button" className={button} disabled={busy} onClick={()=>void inspect()}>Refresh</button><button type="button" className={button} disabled={busy} onClick={()=>setOpen(false)}>Close</button></div>
    </div>
    {error&&<p role="alert" className="text-xs text-destructive">{error}</p>}
    {state&&<>
      {state.endpointId&&<p className="break-all text-xs text-muted-foreground">Current Stripe endpoint: {state.endpointId}</p>}
      {state.pendingEndpointId&&<p className="break-all text-xs text-muted-foreground">Replacement: {state.pendingEndpointId}</p>}
      {!managed&&<>
        <p className="text-xs text-muted-foreground">Select an account-owned restricted Stripe key with account-read and webhook endpoint read/write permissions. Signing secrets stay in Vault.</p>
        <label className="space-y-1 text-xs font-medium">Vault credential<select className={input} value={credentialId} onChange={event=>setCredentialId(event.target.value)}><option value="">Select Stripe key</option>{state.credentials?.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        {!state.credentials?.length&&<p className="text-xs text-muted-foreground">Add a restricted Stripe API key for your own Stripe account under Settings → Vault, with account read and webhook endpoint management permissions. Then refresh.</p>}
        {eventInput}
        {state.secretConfigured?<><label className="space-y-1 text-xs font-medium">Existing Stripe endpoint ID<input className={input} value={endpointId} onChange={event=>setEndpointId(event.target.value)} placeholder="we_…" /></label>
          {!state.lastVerifiedAt&&<p className="text-xs text-muted-foreground">Receive a genuine signed event before adopting the existing endpoint.</p>}
          <button type="button" className={button} disabled={busy||!credentialId||!state.lastVerifiedAt||!/^we_[A-Za-z0-9]+$/.test(endpointId)} onClick={()=>void mutate("adopt")}>Adopt verified endpoint</button>
        </>:<button type="button" className={button} disabled={busy||!credentialId||!events.trim()||state.status!=="pending"} onClick={()=>void mutate("provision")}>Provision in Stripe</button>}
      </>}
      {managed&&state.phase==="creating"&&<button type="button" className={button} disabled={busy} onClick={()=>void mutate("provision")}>Resume provisioning</button>}
      {managed&&state.phase==="creating_replacement"&&<button type="button" className={button} disabled={busy} onClick={()=>void mutate("rotate")}>Resume rotation</button>}
      {managed&&state.phase==="awaiting_delivery"&&<p className="text-xs text-muted-foreground">Send a genuine Stripe event to verify this receiver. Its workflow subscriptions remain account-scoped.</p>}
      {managed&&state.phase==="awaiting_replacement_delivery"&&<p className="text-xs text-muted-foreground">The previous endpoint remains enabled. Send a real subscribed Stripe event to the replacement and refresh.</p>}
      {managed&&(state.phase==="verified"||idle||state.controlAction==="retire")&&<label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} />{state.phase==="verified"?"I checked Workbench for unresolved deliveries. Disable the previous endpoint.":"I confirm retirement of this receiver and disabling its Stripe endpoint."}</label>}
      {managed&&state.phase==="verified"&&<button type="button" className={button} disabled={busy||!confirmed} onClick={()=>void mutate("finalize")}>Complete rotation</button>}
      {managed&&idle&&state.status!=="retired"&&<>
        {eventInput}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={busy||!events.trim()} onClick={()=>void mutate("update-events")}>Save event subscriptions</button>
          <button type="button" className={button} disabled={busy||state.status!=="active"} onClick={()=>void mutate("rotate")}>Rotate signing secret</button>
          <button type="button" className={button} disabled={busy} onClick={()=>void mutate(state.status==="disabled"?"resume":"pause")}>{state.status==="disabled"?"Enable":"Pause"}</button>
          <button type="button" className={button} disabled={busy||!confirmed} onClick={()=>void mutate("retire")}>Retire</button>
        </div>
      </>}
      {managed&&state.controlAction&&<button type="button" className={button} disabled={busy||(state.controlAction==="retire"&&!confirmed)} onClick={()=>void mutate(state.controlAction!)}>Resume {state.controlAction.replace("-"," ")}</button>}
    </>}
  </section>;
}
