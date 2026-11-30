import { Hand, Settings2, ShieldAlert, ShieldCheck, Check, Settings } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useState } from "react";

export function CodeApprovalMenu(){
  const [open,setOpen]=useState(false);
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
      </DialogContent>
    </Dialog>
  </>;
}
