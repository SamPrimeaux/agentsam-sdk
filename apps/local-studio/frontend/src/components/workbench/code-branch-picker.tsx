import { useState } from "react";
import { Check, ChevronDown, GitBranch } from "lucide-react";
import type { Project } from "@inneranimalmedia/agentsam-local-shared";
import { agentsamdExec } from "@/lib/work/agentsamd-client";
import { trustedLoopbackRuntimeOrigin } from "@/lib/work/workspace-origin";
import { useWorkStore } from "@/lib/work/store";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";

export function CodeBranchPicker({project}:{project:Project}) {
  const [branches,setBranches]=useState<string[]>([]);
  const [current,setCurrent]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [open,setOpen]=useState(false);
  const canQuery=project.kind==="filesystem" && Boolean(project.workspaceRoot && project.runtimeBaseUrl && trustedLoopbackRuntimeOrigin(project.runtimeBaseUrl));
  async function git(args:string[]) {
    if(!canQuery)throw Error("Connect an authorized local workspace first.");
    const result=await agentsamdExec("git",args,{cwd:project.workspaceRoot!,timeoutMs:10000});
    if(!result.ok || result.exit_code!==0)throw Error(result.stderr.trim() || "Git command failed");
    return result.stdout.trim();
  }
  async function load(){
    setBusy(true);setError("");setBranches([]);setCurrent("");
    try{
      const root=await git(["rev-parse","--show-toplevel"]);
      if(root.replace(/\/$/,"")!==project.workspaceRoot!.replace(/\/$/,""))throw Error("Select the repository root before switching branches.");
      const active=await git(["branch","--show-current"]);
      const refs=await git(["for-each-ref","--sort=-committerdate","--format=%(refname:short)","refs/heads/"]);
      setCurrent(active);
      setBranches([...new Set([active,...refs.split("\n")].filter(Boolean))]);
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  async function choose(branch:string){
    setError("");setBusy(true);
    try{
      if(!branches.includes(branch))throw Error("Unknown branch.");
      if(useWorkStore.getState().streamingIds.length)throw Error("Finish active agent work before switching branches.");
      const dirty=await git(["status","--porcelain"]);
      if(dirty)throw Error("Commit or stash your changes before switching branches.");
      await git(["switch","--",branch]);
      const actual=await git(["branch","--show-current"]);
      if(actual!==branch)throw Error("Branch switch could not be verified.");
      useWorkStore.getState().patchProject(project.id,p=>({...p,git:{...p.git,branch:actual}}));
      setCurrent(actual);setOpen(false);
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  return <DropdownMenu open={open} onOpenChange={next=>{setOpen(next);if(next)void load();}}>
    <DropdownMenuTrigger asChild><button type="button" className="code-workspace__context-chip"><GitBranch/><span>{current || (canQuery ? "Choose branch" : "No local repository")}</span><ChevronDown/></button></DropdownMenuTrigger>
    <DropdownMenuContent align="start" side="top" className="max-h-[min(300px,50dvh)] w-[min(320px,90vw)] overflow-auto">
      <DropdownMenuLabel>Recent branches</DropdownMenuLabel>
      {busy && <p className="p-2 text-muted-foreground">Checking repository…</p>}
      {error && <p role="alert" className="p-2 text-sm text-destructive">{error}</p>}
      {branches.map(branch=><DropdownMenuItem key={branch} disabled={busy} onSelect={event=>{event.preventDefault();void choose(branch);}}><span className="w-4 shrink-0">{branch===current?<Check size={16}/>:null}</span><GitBranch size={16}/><span className="min-w-0 break-all">{branch}</span></DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}
