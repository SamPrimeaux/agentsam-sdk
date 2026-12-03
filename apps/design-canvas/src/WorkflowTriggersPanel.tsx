import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CalendarClock, CheckCircle2, CirclePause, Play, Plus, RefreshCw, ShieldCheck, Trash2, X } from 'lucide-react';
import type { WorkflowGraph } from '@inneranimalmedia/agentsam-workbench/workflows';

type Hook = {
  id:string; name:string; description?:string; enabled:boolean; readOnly:boolean; canToggle:boolean;
  eventType:string|null; handlerType:string; workflowId:string|null; runCount:number;
  lastStatus?:string|null; lastRunAt?:string|null;
};
type HookAccess = { create:boolean; update:boolean; remove:boolean; toggle:boolean };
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
  const active=graph.lifecycle==='active';

  const refresh=useCallback(async()=>{
    if(previewMode||!active)return;
    setLoading(true);setError('');
    try{
      const response=await fetch('/api/settings/hooks',{cache:'no-store',credentials:'same-origin'});
      const data=await response.json().catch(()=>null);
      if(!response.ok||!data?.ok)throw new Error(data?.error||'Workflow event triggers are unavailable.');
      setAccess(data.access||{create:false,update:false,remove:false,toggle:false});
      setHooks((data.hooks||[]).filter((hook:Hook)=>hook.workflowId===graph.id&&hook.handlerType==='workflow'));
    }catch(cause){setError(cause instanceof Error?cause.message:'Could not load workflow triggers.');}
    finally{setLoading(false);}
  },[active,graph.id,previewMode]);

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
        <div className="pt-wf-trigger-section-title"><span>Workflow events</span>{loading&&<RefreshCw size={13} className="pt-wf-trigger-spin"/>}</div>
        <p className="pt-wf-trigger-copy">Start this workflow when another workflow you can run starts, completes, or fails. The current hook system does not filter by a specific source workflow; self-triggering and cycles are blocked by runtime safeguards.</p>
        {!active&&!previewMode ? <div className="pt-wf-trigger-gate"><ShieldCheck size={17}/><div><strong>Publish this workflow first</strong><p>Event triggers can only target a published, runnable workflow.</p></div></div> : null}
        {EVENTS.map(event=>{
          const matches=hooks.filter(hook=>hook.eventType===event.eventType);
          return <article className="pt-wf-trigger-event" key={event.eventType}>
            <div className="pt-wf-trigger-event-copy"><strong>{event.title}</strong><p>{event.description}</p>
              {matches.map(hook=><div className="pt-wf-trigger-existing" key={hook.id}>
                <span className={hook.enabled?'is-enabled':'is-disabled'}>{hook.enabled?<CheckCircle2 size={13}/>:<CirclePause size={13}/>}</span>
                <span>{hook.enabled?'Enabled':'Paused'} · {hook.runCount} {hook.runCount===1?'run':'runs'}</span>
                {hook.canToggle&&access.toggle&&<button type="button" disabled={busy===hook.id} onClick={()=>void mutate(hook.id,`/api/settings/hooks/${encodeURIComponent(hook.id)}/enabled`,'PUT',{enabled:!hook.enabled})}>{hook.enabled?'Pause':'Enable'}</button>}
                {!hook.readOnly&&access.remove&&<button type="button" className="is-danger" aria-label="Remove trigger" disabled={busy===hook.id} onClick={()=>void mutate(hook.id,`/api/settings/hooks/${encodeURIComponent(hook.id)}`,'DELETE')}><Trash2 size={13}/></button>}
              </div>)}
            </div>
            {!previewMode&&!active ? <span className="pt-wf-trigger-locked">Publish first</span> : !previewMode&&!matches.length ? <button type="button" className="pt-wf-trigger-add" disabled={!access.create||busy!==null||loading} onClick={()=>add(event.eventType,event.short)}><Plus size={14}/> Add trigger</button> : previewMode?<span className="pt-wf-trigger-locked">Preview only</span>:null}
          </article>;
        })}
        {!previewMode&&active&&!access.create&&!loading&&<p className="pt-wf-trigger-footnote">Your account does not currently have permission to manage workflow hooks.</p>}
        <p className="pt-wf-trigger-footnote">Webhook, form, app-event and chat-message starts are not offered here yet because their workflow trigger adapters are not connected to this runtime.</p>
      </section>
    </div>
  </aside>;
}
