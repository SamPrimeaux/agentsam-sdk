import type { ReactNode } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CalendarClock, CheckCircle2, CirclePause, Play, Plus, RefreshCw, ShieldCheck, Trash2, X } from 'lucide-react';
import type { WorkflowGraph } from '@inneranimalmedia/agentsam-workbench/workflows';
function Tooltip({label,children}:{label:string;children:ReactNode}){return <span className="pt-wf-tip" data-tip={label}>{children}</span>;}

type Hook = {
  id:string; name:string; description?:string; enabled:boolean; readOnly:boolean; canToggle:boolean;
  eventType:string|null; handlerType:string; workflowId:string|null; runCount:number;
  lastStatus?:string|null; lastRunAt?:string|null;
};
type HookAccess = { create:boolean; update:boolean; remove:boolean; toggle:boolean };
type HookEventOption = { value:string; label:string };
type Receiver = { direction?:string; provider?:string; status?:string; secretConfigured?:boolean; lastVerifiedAt?:number|null };
const STRIPE_SETUP_HREF = '/admin/settings/operations';

function receiverState(receivers:Receiver[]|null){
  if(!receivers)return null;
  const live=receivers.filter(item=>item.status!=='retired');
  if(live.some(item=>item.lastVerifiedAt))return {ready:true,title:'Stripe is connected',detail:'Your receiver has verified a delivery from Stripe.'};
  if(live.some(item=>item.secretConfigured))return {ready:false,title:'Waiting for the first Stripe delivery',detail:'Send a test event from Stripe to confirm the receiver.'};
  if(live.length)return {ready:false,title:'Add the Stripe signing secret',detail:'Edit your Stripe receiver and enter the signing secret Stripe issued for its URL.'};
  return {ready:false,title:'Connect Stripe first',detail:'Create an inbound Stripe receiver, then add its URL as a webhook endpoint in Stripe.'};
}
const EVENTS = [
  {eventType:'workflow.started', title:'When another workflow starts', description:'Start this workflow after a different workflow begins.', short:'starts'},
  {eventType:'workflow.completed', title:'When another workflow completes', description:'Start this workflow after a different workflow finishes successfully.', short:'completes'},
  {eventType:'workflow.failed', title:'When another workflow fails', description:'Start this workflow when a different workflow reports a failure.', short:'fails'},
] as const;

export function WorkflowTriggersPanel({graph,previewMode,onClose,onOpenRuns}:{
  graph:WorkflowGraph; previewMode?:boolean; onClose:()=>void; onOpenRuns:()=>void;
}) {
  const [hooks,setHooks]=useState<Hook[]>([]);
  const [access,setAccess]=useState<HookAccess>({create:false,update:false,remove:false,toggle:false});
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState<string|null>(null);
  const [error,setError]=useState('');
  const [stripeEvents,setStripeEvents]=useState<HookEventOption[]>([]);
  const [stripeEvent,setStripeEvent]=useState(typeof graph.metadata?.triggerEvent==='string'?graph.metadata.triggerEvent:'');
  const [receivers,setReceivers]=useState<Receiver[]|null>(null);
  const active=graph.lifecycle==='active';

  const refresh=useCallback(async()=>{
    if(previewMode)return;
    setLoading(true);setError('');
    // Receiver status is advisory; a host without webhook operations still lists triggers.
    void fetch('/api/operations/webhooks',{cache:'no-store',credentials:'same-origin'})
      .then(async response=>{const data=await response.json();setReceivers(response.ok&&data?.ok?(data.webhooks||[]).filter((item:Receiver)=>item.direction==='inbound'&&item.provider==='stripe'):null);})
      .catch(()=>setReceivers(null));
    try{
      const response=await fetch('/api/settings/hooks',{cache:'no-store',credentials:'same-origin'});
      const data=await response.json().catch(()=>null);
      if(!response.ok||!data?.ok)throw new Error(data?.error||'Workflow event triggers are unavailable.');
      setAccess(data.access||{create:false,update:false,remove:false,toggle:false});
      setStripeEvents((data.events||[]).filter((item:HookEventOption)=>item.value.startsWith('stripe.')));
      setHooks((data.hooks||[]).filter((hook:Hook)=>hook.workflowId===graph.id&&hook.handlerType==='workflow'));
    }catch(cause){setError(cause instanceof Error?cause.message:'Could not load workflow triggers.');}
    finally{setLoading(false);}
  },[graph.id,previewMode]);

  useEffect(()=>{void refresh();},[refresh]);

  async function mutate(key:string,path:string,method:'POST'|'PUT'|'DELETE',body?:object){
    if(busy)return;
    setBusy(key);setError('');
    try{
      const response=await fetch(path,{method,cache:'no-store',credentials:'same-origin',headers:{...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
      const data=await response.json().catch(()=>null);
      if(!response.ok||!data?.ok)throw new Error(data?.error||'The trigger could not be updated.');
      await refresh();
    }catch(cause){setError(cause instanceof Error?cause.message:'The trigger could not be updated.');}
    finally{setBusy(null);}
  }

  function add(eventType:string,short:string){
    const name=`${graph.displayName.slice(0,38)} · ${short} ${graph.id.slice(-5)}`.slice(0,80);
    const description=`Start this workflow when another workflow in your AgentSam user context ${short}.`;
    void mutate(eventType,'/api/settings/hooks','POST',{name,description,eventType,handlerType:'workflow',workflowId:graph.id,priority:100,enabled:true});
  }

  function addStripe(option:HookEventOption){
    const name=`${graph.displayName.slice(0,38)} · ${option.label.slice(0,30)} ${graph.id.slice(-5)}`.slice(0,80);
    void mutate(option.value,'/api/settings/hooks','POST',{name,description:`Start this workflow: ${option.label}.`,eventType:option.value,handlerType:'workflow',workflowId:graph.id,priority:100,enabled:true});
  }

  function existing(hook:Hook){
    return <div className="pt-wf-trigger-existing" key={hook.id}>
      <span className={hook.enabled?'is-enabled':'is-disabled'}>{hook.enabled?<CheckCircle2 size={13}/>:<CirclePause size={13}/>}</span>
      <span>{hook.enabled?'Enabled':'Paused'} · {hook.runCount} {hook.runCount===1?'run':'runs'}</span>
      {hook.canToggle&&access.toggle&&<button type="button" disabled={busy===hook.id} onClick={()=>void mutate(hook.id,`/api/settings/hooks/${encodeURIComponent(hook.id)}/enabled`,'PUT',{enabled:!hook.enabled})}>{hook.enabled?'Pause':'Enable'}</button>}
      {!hook.readOnly&&access.remove&&<Tooltip label="Remove trigger"><button type="button" className="is-danger" aria-label="Remove trigger" disabled={busy===hook.id} onClick={()=>void mutate(hook.id,`/api/settings/hooks/${encodeURIComponent(hook.id)}`,'DELETE')}><Trash2 size={13}/></button></Tooltip>}
    </div>;
  }

  const stripe=receiverState(receivers);
  const stripeHooks=hooks.filter(hook=>hook.eventType?.startsWith('stripe.'));
  const chosenStripe=stripeEvents.find(item=>item.value===stripeEvent);
  const chosenAdded=stripeHooks.some(hook=>hook.eventType===stripeEvent);

  return <aside className="pt-wf-discussion pt-wf-trigger-panel" aria-label="Workflow start triggers">
    <header>
      <div><strong>Start triggers</strong><small>Choose how this workflow begins</small></div>
      <button className="pt-wf-icon" type="button" aria-label="Close triggers" onClick={onClose}><X size={16}/></button>
    </header>
    <div className="pt-wf-trigger-body">
      {error&&<p className="pt-wf-trigger-error" role="alert"><AlertCircle size={15}/>{error}<button type="button" onClick={()=>void refresh()} aria-label="Retry loading triggers"><RefreshCw size={13}/></button></p>}
      {previewMode&&<div className="pt-wf-trigger-preview"><ShieldCheck size={18}/><div><strong>Local preview only</strong><p>Trigger changes are disabled here. Nothing in your account or production database can be changed from this preview.</p></div></div>}
      <section className="pt-wf-trigger-section">
        <div className="pt-wf-trigger-section-title"><span>Available start methods</span></div>
        <article className="pt-wf-trigger-method">
          <span className="pt-wf-trigger-icon"><Play size={17}/></span>
          <div><strong>Manual start</strong><p>Start it from AgentSam whenever you need it.</p></div>
          <span className="pt-wf-trigger-status">Available</span>
        </article>
        <article className="pt-wf-trigger-method">
          <span className="pt-wf-trigger-icon"><CalendarClock size={17}/></span>
          <div><strong>One-time schedule</strong><p>Choose a date and time for a single run.</p></div>
          <button type="button" onClick={onOpenRuns}>Open runs</button>
        </article>
      </section>

      <section className="pt-wf-trigger-section">
        <div className="pt-wf-trigger-section-title"><span>Stripe events</span></div>
        <p className="pt-wf-trigger-copy">Start a run when your Stripe webhook receiver verifies a payment, invoice, subscription or dispute event. The run receives the event type, IDs, amount and status, not names, emails or card details.</p>
        {!previewMode&&stripe&&<div className="pt-wf-trigger-gate">{stripe.ready?<CheckCircle2 size={17}/>:<ShieldCheck size={17}/>}<div><strong>{stripe.title}</strong><p>{stripe.detail} <a href={STRIPE_SETUP_HREF}>{stripe.ready?'Manage webhooks':'Open webhooks'}</a></p></div></div>}
        {stripeHooks.map(hook=><article className="pt-wf-trigger-event" key={hook.id}><div className="pt-wf-trigger-event-copy"><strong>{stripeEvents.find(item=>item.value===hook.eventType)?.label||hook.eventType}</strong>{existing(hook)}</div></article>)}
        {previewMode?<span className="pt-wf-trigger-locked">Preview only</span>:<div className="pt-wf-trigger-pick">
          <select aria-label="Stripe event" value={stripeEvent} disabled={busy!==null||loading} onChange={event=>setStripeEvent(event.target.value)}>
            <option value="">Choose a Stripe event</option>
            {stripeEvents.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
          {active?<button type="button" className="pt-wf-trigger-add" disabled={!chosenStripe||chosenAdded||!access.create||busy!==null||loading} onClick={()=>chosenStripe&&addStripe(chosenStripe)}><Plus size={14}/> {chosenAdded?'Added':'Add trigger'}</button>:<span className="pt-wf-trigger-locked">Publish first</span>}
        </div>}
      </section>

      <section className="pt-wf-trigger-section">
        <div className="pt-wf-trigger-section-title"><span>Workflow events</span>{loading&&<RefreshCw size={13} className="pt-wf-trigger-spin"/>}</div>
        <p className="pt-wf-trigger-copy">Start this workflow when another workflow you can run starts, completes, or fails. The current hook system does not filter by a specific source workflow; self-triggering and cycles are blocked by runtime safeguards.</p>
        {!active&&!previewMode ? <div className="pt-wf-trigger-gate"><ShieldCheck size={17}/><div><strong>Publish this workflow first</strong><p>Event triggers can only target a published, runnable workflow.</p></div></div> : null}
        {EVENTS.map(event=>{
          const matches=hooks.filter(hook=>hook.eventType===event.eventType);
          return <article className="pt-wf-trigger-event" key={event.eventType}>
            <div className="pt-wf-trigger-event-copy"><strong>{event.title}</strong><p>{event.description}</p>
              {matches.map(existing)}
            </div>
            {!previewMode&&!active ? <span className="pt-wf-trigger-locked">Publish first</span> : !previewMode&&!matches.length ? <button type="button" className="pt-wf-trigger-add" disabled={!access.create||busy!==null||loading} onClick={()=>add(event.eventType,event.short)}><Plus size={14}/> Add trigger</button> : previewMode?<span className="pt-wf-trigger-locked">Preview only</span>:null}
          </article>;
        })}
        {!previewMode&&active&&!access.create&&!loading&&<p className="pt-wf-trigger-footnote">Your account does not currently have permission to manage workflow hooks.</p>}
        <p className="pt-wf-trigger-footnote">Recurring schedules, form submissions and chat messages cannot start a workflow yet.</p>
      </section>
    </div>
  </aside>;
}
