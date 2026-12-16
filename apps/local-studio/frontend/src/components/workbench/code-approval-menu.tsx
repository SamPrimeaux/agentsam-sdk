import { Hand, Settings2, ShieldCheck, Check, RefreshCw, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useEffect, useState } from "react";

type Approval={id:string;conversationId?:string;sessionId?:string;actionSummary?:string;toolName?:string;toolKey?:string;riskLevel?:string;sanitizedInput?:Record<string,unknown>};
const endpoint="/api/agent-control/v1/approvals";
const policyEndpoint="/api/settings/agents/policy";
type ApprovalMode="ask"|"auto"|"custom";
const MODE_LABEL:Record<ApprovalMode,string>={ask:"Ask for approval",auto:"Run automatically",custom:"Custom"};

export function CodeApprovalMenu({sessionId}:{sessionId:string}){
  const [open,setOpen]=useState(false);
  const [mobile,setMobile]=useState(()=>typeof window!=="undefined"&&window.matchMedia("(max-width: 640px)").matches);
  const [items,setItems]=useState<Approval[]>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const [mode,setMode]=useState<ApprovalMode|null>(null);

  useEffect(()=>{
    const media=window.matchMedia("(max-width: 640px)");
    const update=()=>setMobile(media.matches);
    update();
    media.addEventListener("change",update);
    return ()=>media.removeEventListener("change",update);
  },[]);

  useEffect(()=>{
    const abort=new AbortController();
    fetch(policyEndpoint,{credentials:"same-origin",signal:abort.signal})
      .then(async r=>{if(!r.ok)return;const b=await r.json();if(["ask","auto","custom"].includes(b.policy?.approvalMode))setMode(b.policy.approvalMode);})
      .catch(()=>{});
    return ()=>abort.abort();
  },[]);

  useEffect(()=>{
    if(!open)return;
    const abort=new AbortController();
    setBusy(true);setError("");
    Promise.all([
      fetch(policyEndpoint,{credentials:"same-origin",signal:abort.signal}),
      fetch(endpoint+"?status=pending&limit=100",{credentials:"same-origin",signal:abort.signal}),
    ]).then(async([policyResponse,approvalResponse])=>{
      if(!policyResponse.ok)throw Error("Account policy service unavailable");
      if(!approvalResponse.ok)throw Error("Approval service unavailable ("+approvalResponse.status+")");
      const policyBody=await policyResponse.json();
      const approvalBody=await approvalResponse.json();
      if(!["ask","auto","custom"].includes(policyBody.policy?.approvalMode))throw Error("Invalid account policy response");
      if(!Array.isArray(approvalBody))throw Error("Unexpected approval response");
      setMode(policyBody.policy.approvalMode);
      setItems(approvalBody.filter((item:Approval)=>item.conversationId===sessionId || item.sessionId===sessionId));
    }).catch(e=>{if(!abort.signal.aborted)setError(e instanceof Error?e.message:String(e));})
      .finally(()=>{if(!abort.signal.aborted)setBusy(false);});
    return ()=>abort.abort();
  },[open,sessionId,revision]);

  async function saveMode(next:ApprovalMode){
    setBusy(true);setError("");
    try{
      const response=await fetch(policyEndpoint,{method:"PUT",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({approvalMode:next})});
      if(!response.ok)throw Error("Could not save account policy");
      const body=await response.json();
      if(body.policy?.approvalMode!==next)throw Error("Policy update could not be verified");
      setMode(next);
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setBusy(false);}
  }

  async function decide(id:string,decision:"approved"|"denied"){
    setBusy(true);setError("");
    try{
      const response=await fetch(endpoint+"/"+encodeURIComponent(id)+"/decision",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({decision})});
      if(!response.ok)throw Error("Could not record decision ("+response.status+")");
      setRevision(v=>v+1);
    }catch(e){setError(e instanceof Error?e.message:String(e));setBusy(false);}
  }

  const shown:ApprovalMode=mode??"auto";
  const changeOpen=(next:boolean)=>setOpen(next);
  const trigger=(
    <button type="button" className="code-approval-trigger" data-mode={shown} aria-label={"Account execution policy: "+MODE_LABEL[shown]}>
      <ShieldCheck size={15} aria-hidden="true"/>
      <span className="code-approval-trigger__label">{MODE_LABEL[shown]}</span>
    </button>
  );
  const panel=(
    <div className="code-approval-panel">
      <header className="code-approval-header">
        <div>
          <h2 id="code-approval-title">How should AgentSam run authorized tools?</h2>
          <p id="code-approval-description">Plugin installation and OAuth consent authorize tool access. This is the single account-wide execution preference; tool definitions do not add per-call approvals.</p>
        </div>
        <button type="button" className="code-approval-close" onClick={()=>changeOpen(false)} aria-label="Close approval settings">
          <X size={17} aria-hidden="true"/>
        </button>
      </header>
      <div className="code-approval-options" role="group" aria-label="Account execution policy">
        <button type="button" className="code-approval-option" data-mode="auto" aria-pressed={mode==="auto"} disabled={busy||mode===null} onClick={()=>void saveMode("auto")}>
          <ShieldCheck size={21} aria-hidden="true"/><span><strong>Run automatically</strong><small>Use plugin-granted permissions without another prompt. Account-wide restrictions still apply.</small></span>{mode==="auto"&&<Check size={19} aria-hidden="true"/>}
        </button>
        <button type="button" className="code-approval-option" data-mode="ask" aria-pressed={mode==="ask"} disabled={busy||mode===null} onClick={()=>void saveMode("ask")}>
          <Hand size={21} aria-hidden="true"/><span><strong>Ask for approval</strong><small>Require one account-wide approval before tool execution.</small></span>{mode==="ask"&&<Check size={19} aria-hidden="true"/>}
        </button>
        <button type="button" className="code-approval-option" data-mode="custom" aria-pressed={mode==="custom"} disabled={busy||mode===null} onClick={()=>void saveMode("custom")}>
          <Settings2 size={21} aria-hidden="true"/><span><strong>Custom</strong><small>Use configured account-wide policy rules.</small></span>{mode==="custom"&&<Check size={19} aria-hidden="true"/>}
        </button>
      </div>
      <div className="code-approval-section-header">
        <strong>Session approvals</strong>
        <button type="button" className="code-approval-refresh" aria-label="Refresh pending approvals" disabled={busy} onClick={()=>setRevision(v=>v+1)}><RefreshCw size={16}/></button>
      </div>
      {error&&<p role="alert" className="code-approval-error">{error}</p>}
      {!items.length&&!busy&&!error&&<p className="code-approval-empty">No pending approvals for this session.</p>}
      {items.map(item=><div key={item.id} className="code-approval-request">
        <strong>{item.actionSummary||item.toolName||item.toolKey||"Action approval"}</strong>
        <small>{item.riskLevel||"Review required"}</small>
        {item.sanitizedInput&&<pre>{JSON.stringify(item.sanitizedInput,null,2)}</pre>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={()=>void decide(item.id,"denied")}>Deny</button>
          <button type="button" disabled={busy} onClick={()=>void decide(item.id,"approved")}>Approve this action</button>
        </div>
      </div>)}
    </div>
  );

  return mobile ? (
    <>
      <button type="button" className="code-approval-trigger" onClick={()=>setOpen(true)} data-mode={shown} aria-label={"Account execution policy: "+MODE_LABEL[shown]}>
        <ShieldCheck size={15} aria-hidden="true"/>
        <span className="code-approval-trigger__label">{MODE_LABEL[shown]}</span>
      </button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent className="code-approval-sheet code-approval-sheet--mobile">
          <DialogTitle className="sr-only">Account execution policy and session approvals</DialogTitle>
          <DialogDescription className="sr-only">Choose the account-wide execution policy and review pending approvals.</DialogDescription>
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
