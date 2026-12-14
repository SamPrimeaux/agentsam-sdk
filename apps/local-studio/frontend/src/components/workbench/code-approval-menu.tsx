import { Hand, Settings2, ShieldAlert, ShieldCheck, Check, Settings, RefreshCw, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useEffect, useState } from "react";
import { useWorkStore } from "@/lib/work/store";

type Approval={id:string;conversationId?:string;sessionId?:string;actionSummary?:string;toolName?:string;toolKey?:string;riskLevel?:string;sanitizedInput?:Record<string,unknown>};
const endpoint="/api/agent-control/v1/approvals";
const policyEndpoint="/api/settings/agents/policy";
type ApprovalMode="ask"|"auto"|"custom"|"full";
const MODE_LABEL:Record<ApprovalMode,string>={ask:"Ask for approval",auto:"Approve for me",custom:"Custom",full:"Full access"};
type TrustedAction={toolKey:string;label:string;trusted:boolean;editable:boolean};
export function CodeApprovalMenu({sessionId}:{sessionId:string}){
  const [open,setOpen]=useState(false);
  const [mobile,setMobile]=useState(()=>typeof window!=="undefined"&&window.matchMedia("(max-width: 640px)").matches);
  const [items,setItems]=useState<Approval[]>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const [mode,setMode]=useState<ApprovalMode|null>(null);
  const [actions,setActions]=useState<TrustedAction[]>([]);
  const [actionsOpen,setActionsOpen]=useState(false);
  const [confirmFullAccess,setConfirmFullAccess]=useState(false);
  const modelSelection=useWorkStore(s=>s.modelSelection);
  const modelContext=[modelSelection?.model_id,modelSelection?.reasoning_effort&&modelSelection.reasoning_effort!=="auto"?modelSelection.reasoning_effort:null].filter(Boolean).join(" · ")||"the selected model";
  useEffect(()=>{
    const media=window.matchMedia("(max-width: 640px)");
    const update=()=>setMobile(media.matches);
    update();
    media.addEventListener("change",update);
    return ()=>media.removeEventListener("change",update);
  },[]);
  useEffect(()=>{
    // The composer label shows the saved policy, so read it once up front.
    const abort=new AbortController();
    fetch(policyEndpoint,{credentials:"same-origin",signal:abort.signal}).then(async r=>{if(!r.ok)return;const b=await r.json();if(["ask","auto","custom","full"].includes(b.policy?.approvalMode))setMode(b.policy.approvalMode);}).catch(()=>{});
    return ()=>abort.abort();
  },[]);
  useEffect(()=>{
    if(!open)return;
    const abort=new AbortController();
    setBusy(true);setError("");
    setMode(null);
    fetch(policyEndpoint,{credentials:"same-origin",signal:abort.signal}).then(async response=>{if(!response.ok)throw Error("Policy service unavailable");const body=await response.json();if(!["ask","auto","custom","full"].includes(body.policy?.approvalMode))throw Error("Invalid policy response");setMode(body.policy.approvalMode);}).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
    fetch(endpoint+"?status=pending&limit=100",{credentials:"same-origin",signal:abort.signal}).then(async response=>{
      if(!response.ok)throw Error("Approval service unavailable ("+response.status+")");
      const body=await response.json();
      if(!Array.isArray(body))throw Error("Unexpected approval response");
      setItems(body.filter((item:Approval)=>item.conversationId===sessionId || item.sessionId===sessionId));
    }).catch(e=>{if(!abort.signal.aborted)setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(!abort.signal.aborted)setBusy(false);});
    return ()=>abort.abort();
  },[open,sessionId,revision]);
  useEffect(()=>{
    if(!open||!actionsOpen)return;
    const abort=new AbortController();
    fetch(policyEndpoint+"/trusted-actions",{credentials:"same-origin",signal:abort.signal})
      .then(async r=>{if(!r.ok)throw Error("Trusted actions unavailable");const b=await r.json();setActions(b.actions||[]);})
      .catch(e=>{if(!abort.signal.aborted)setError(e.message);});
    return ()=>abort.abort();
  },[open,actionsOpen,revision]);
  async function trustAction(action:TrustedAction){
    setBusy(true);setError("");
    try {
      const r=await fetch(policyEndpoint+"/trusted-actions",{method:"PUT",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({toolKey:action.toolKey,trusted:!action.trusted})});
      if(!r.ok)throw Error("Trusted action could not be updated");
      const b=await r.json();setActions(b.actions||[]);
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  async function saveMode(next:ApprovalMode){
    setBusy(true);setError("");
    try{
      const response=await fetch(policyEndpoint,{method:"PUT",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({approvalMode:next})});
      if(!response.ok)throw Error("Could not save account policy");
      const body=await response.json();if(body.policy?.approvalMode!==next)throw Error("Policy update could not be verified");
      setMode(next);
      if(next==="full")setConfirmFullAccess(false);
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  async function decide(id:string,decision:"approved"|"denied"){
    setBusy(true);setError("");
    try{
      const response=await fetch(endpoint+"/"+encodeURIComponent(id)+"/decision",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({decision})});
      if(!response.ok)throw Error("Could not record decision ("+response.status+")");
      setRevision(v=>v+1);
    }catch(e){setError(e instanceof Error?e.message:String(e));setBusy(false);}
  }
  function requestMode(next:ApprovalMode){
    if(next==="full"&&mode!=="full"){setConfirmFullAccess(true);return;}
    void saveMode(next);
  }
  const shown:ApprovalMode=mode??"ask";
  const changeOpen=(next:boolean)=>{setOpen(next);if(!next)setConfirmFullAccess(false);};
  const trigger=(
    <button type="button" className="code-approval-trigger" data-mode={shown} aria-label={"Action approval policy: "+MODE_LABEL[shown]}>
      {shown==="full"?<ShieldAlert size={15} aria-hidden="true"/>:<ShieldCheck size={15} aria-hidden="true"/>}
      <span className="code-approval-trigger__label">{MODE_LABEL[shown]}</span>
    </button>
  );
  const panel=confirmFullAccess ? (
    <div className="code-approval-panel">
      <header className="code-approval-header">
        <div>
          <h2 id="code-approval-title">Use {modelContext} with Full access?</h2>
          <p id="code-approval-description">Full access changes the account's action-approval policy. AgentSam can run permitted actions without another approval prompt. Existing tool authorization, required confirmations and operating-system permissions remain in force.</p>
        </div>
        <button type="button" className="code-approval-close" onClick={()=>changeOpen(false)} aria-label="Close confirmation">
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted" disabled={busy} onClick={()=>setConfirmFullAccess(false)}>Cancel</button>
        <button type="button" className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50" disabled={busy||mode===null} onClick={()=>void saveMode("full")}>{busy?"Saving…":"Confirm Full access"}</button>
      </div>
      {error&&<p role="alert" className="code-approval-error">{error}</p>}
    </div>
  ) : (
    <div className="code-approval-panel">
      <header className="code-approval-header">
        <div>
          <h2 id="code-approval-title">How should AgentSam actions be approved?</h2>
          <p id="code-approval-description">Existing tool authorization and confirmation requirements remain enforced.</p>
        </div>
        <button type="button" className="code-approval-close" onClick={()=>changeOpen(false)} aria-label="Close approval settings">
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="code-approval-options" role="group" aria-label="Action approval policy">
        <button type="button" className="code-approval-option" data-mode="ask" aria-pressed={mode==="ask"} disabled={busy||mode===null} onClick={()=>void saveMode("ask")}>
          <Hand size={21} aria-hidden="true"/><span><strong>Ask for approval</strong><small>Confirm actions that require permission.</small></span>{mode==="ask"&&<Check size={19} aria-hidden="true"/>}
        </button>
        <button type="button" className="code-approval-option" data-mode="auto" aria-pressed={mode==="auto"} disabled={busy||mode===null} onClick={()=>void saveMode("auto")}>
          <ShieldCheck size={21} aria-hidden="true"/><span><strong>Approve for me</strong><small>Save the account default for allowlisted actions. Required confirmations remain enforced.</small></span>{mode==="auto"&&<Check size={19} aria-hidden="true"/>}
        </button>
        <button type="button" className="code-approval-option" data-mode="full" aria-pressed={mode==="full"} disabled={busy||mode===null} onClick={()=>requestMode("full")}>
          <ShieldAlert size={21} aria-hidden="true"/><span><strong>Full access</strong><small>Run permitted actions without another approval prompt.</small></span>{mode==="full"&&<Check size={19} aria-hidden="true"/>}
        </button>
        <button type="button" className="code-approval-option" data-mode="custom" aria-pressed={mode==="custom"} disabled={busy||mode===null} onClick={()=>void saveMode("custom")}>
          <Settings2 size={21} aria-hidden="true"/><span><strong>Custom</strong><small>Use configured agent policies.</small></span>{mode==="custom"&&<Check size={19} aria-hidden="true"/>}
        </button>
      </div>
      <button type="button" className="code-approval-option code-approval-option--secondary" aria-expanded={actionsOpen} onClick={()=>setActionsOpen(v=>!v)}>
        <ShieldCheck size={18} aria-hidden="true"/><span><strong>Trusted actions</strong><small>Manage eligible low-risk read-only actions.</small></span><Settings size={16} aria-hidden="true"/>
      </button>
      {actionsOpen&&<div className="code-approval-request code-approval-trusted-list"><div className="max-h-48 overflow-auto">{actions.map(action=><label key={action.toolKey} className="flex items-center gap-2 py-2"><input type="checkbox" checked={action.trusted} disabled={busy||!action.editable} onChange={()=>void trustAction(action)}/><span className="min-w-0 break-words">{action.label}</span></label>)}{!actions.length&&<small>No eligible installed tools found.</small>}</div></div>}
      <div className="code-approval-section-header"><strong>Session approvals</strong><button type="button" className="code-approval-refresh" aria-label="Refresh pending approvals" disabled={busy} onClick={()=>setRevision(v=>v+1)}><RefreshCw size={16}/></button></div>
      {error && <p role="alert" className="code-approval-error">{error}</p>}
      {!items.length&&!busy&&!error&&<p className="code-approval-empty">No pending approvals for this session.</p>}
      {items.map(item=><div key={item.id} className="code-approval-request">
        <strong>{item.actionSummary || item.toolName || item.toolKey || "Action approval"}</strong>
        <small>{item.riskLevel || "Review required"}</small>
        {item.sanitizedInput&&<pre>{JSON.stringify(item.sanitizedInput,null,2)}</pre>}
        <div className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={()=>void decide(item.id,"denied")}>Deny</button><button type="button" disabled={busy} onClick={()=>void decide(item.id,"approved")}>Approve this action</button></div>
      </div>)}
    </div>
  );
  return mobile ? (
    <>
      <button type="button" className="code-approval-trigger" onClick={()=>setOpen(true)} data-mode={shown} aria-label={"Action approval policy: "+MODE_LABEL[shown]}>
        {shown==="full"?<ShieldAlert size={15} aria-hidden="true"/>:<ShieldCheck size={15} aria-hidden="true"/>}
        <span className="code-approval-trigger__label">{MODE_LABEL[shown]}</span>
      </button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent className="code-approval-sheet code-approval-sheet--mobile">
          <DialogTitle className="sr-only">{confirmFullAccess?"Confirm Full access":"How should AgentSam actions be approved?"}</DialogTitle>
          <DialogDescription className="sr-only">Choose the account approval policy and review pending session approvals.</DialogDescription>
          {panel}
        </DialogContent>
      </Dialog>
    </>
  ) : (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent className="code-approval-popover" side="top" align="start" sideOffset={10} aria-labelledby="code-approval-title" aria-describedby="code-approval-description">
        {panel}
      </PopoverContent>
    </Popover>
  );
}
