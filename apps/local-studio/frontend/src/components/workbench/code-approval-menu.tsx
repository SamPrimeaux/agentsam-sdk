import { Hand, Settings2, ShieldAlert, ShieldCheck, Check, Settings, RefreshCw } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useEffect, useState } from "react";

type Approval={id:string;conversationId?:string;sessionId?:string;actionSummary?:string;toolName?:string;toolKey?:string;riskLevel?:string;sanitizedInput?:Record<string,unknown>};
const endpoint="/api/agent-control/v1/approvals";
export function CodeApprovalMenu({sessionId}:{sessionId:string}){
  const [open,setOpen]=useState(false);
  const [items,setItems]=useState<Approval[]>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    if(!open)return;
    const abort=new AbortController();
    setBusy(true);setError("");
    fetch(endpoint+"?status=pending&limit=100",{credentials:"same-origin",signal:abort.signal}).then(async response=>{
      if(!response.ok)throw Error("Approval service unavailable ("+response.status+")");
      const body=await response.json();
      if(!Array.isArray(body))throw Error("Unexpected approval response");
      setItems(body.filter((item:Approval)=>item.conversationId===sessionId || item.sessionId===sessionId));
    }).catch(e=>{if(!abort.signal.aborted)setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(!abort.signal.aborted)setBusy(false);});
    return ()=>abort.abort();
  },[open,sessionId,revision]);
  async function decide(id:string,decision:"approved"|"denied"){
    setBusy(true);setError("");
    try{
      const response=await fetch(endpoint+"/"+encodeURIComponent(id)+"/decision",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({decision})});
      if(!response.ok)throw Error("Could not record decision ("+response.status+")");
      setRevision(v=>v+1);
    }catch(e){setError(e instanceof Error?e.message:String(e));setBusy(false);}
  }
  return <>
    <button type="button" className="code-approval-trigger" onClick={()=>setOpen(true)} aria-label="Action approval policy"><Settings size={19}/></button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="code-approval-sheet">
        <DialogTitle>How should AgentSam actions be approved?</DialogTitle>
        <DialogDescription>Existing tool authorization and confirmation requirements remain enforced.</DialogDescription>
        <div className="code-approval-options">
          <button type="button" className="code-approval-option" onClick={()=>setOpen(false)}><Hand size={21}/><span><strong>Ask for approval</strong><small>Confirm actions that require permission.</small></span><Check size={19}/></button>
          <button type="button" className="code-approval-option" disabled><ShieldCheck size={21}/><span><strong>Approve for me</strong><small>Automatic approval is not available in this runtime.</small></span></button>
          <button type="button" className="code-approval-option" disabled><ShieldAlert size={21}/><span><strong>Full access</strong><small>Unrestricted execution is not available.</small></span></button>
          <button type="button" className="code-approval-option" onClick={()=>{setOpen(false);window.dispatchEvent(new CustomEvent("agentsam:navigate",{detail:{to:"/admin/settings/agents"}}));}}><Settings2 size={21}/><span><strong>Custom</strong><small>Manage configured agent policies.</small></span></button>
        </div>
        <div className="flex items-center justify-between"><strong>Session approvals</strong><button type="button" aria-label="Refresh pending approvals" disabled={busy} onClick={()=>setRevision(v=>v+1)}><RefreshCw size={16}/></button></div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!items.length&&!busy&&!error&&<p className="text-sm text-muted-foreground">No pending approvals for this session.</p>}
        {items.map(item=><div key={item.id} className="code-approval-request">
          <strong>{item.actionSummary || item.toolName || item.toolKey || "Action approval"}</strong>
          <small>{item.riskLevel || "Review required"}</small>
          {item.sanitizedInput&&<pre>{JSON.stringify(item.sanitizedInput,null,2)}</pre>}
          <div className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={()=>void decide(item.id,"denied")}>Deny</button><button type="button" disabled={busy} onClick={()=>void decide(item.id,"approved")}>Approve this action</button></div>
        </div>)}
      </DialogContent>
    </Dialog>
  </>;
}
