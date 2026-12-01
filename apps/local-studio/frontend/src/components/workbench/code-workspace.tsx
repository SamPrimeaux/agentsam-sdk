import { useEffect, useMemo, useState } from "react";
import { listLocalStudioConnections, type RegisteredMachineConnection } from "@/lib/connections/client";
import { useTerminalSessionStore } from "@/lib/work/terminal-sessions";
import { ChevronDown, FolderOpen, Laptop, PanelRight, Plus } from "lucide-react";
import { Composer } from "@/components/workbench/composer";
import { CodeBranchPicker } from "./code-branch-picker";
import { MessageList } from "@/components/workbench/thread";
import { WorkspaceGate } from "@/components/workbench/workspace-gate";
import { FilesStage } from "@/components/workbench/files";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkStore } from "@/lib/work/store";
import { IconAction } from "@/components/ui/icon-action";
import "./code-workspace.css";

type Props = { active?: boolean };

/**
 * Code is a first-class application environment, not an AgentSam chat mode or
 * a Files tab. It owns its own project and session context while sharing the
 * canonical filesystem/Monaco/terminal host and the shell's persistent Side Stage.
 * The conversation is the default canvas; tools open only when explicitly requested.
 */
export function CodeWorkspace({ active = true }: Props) {
  const hydrated = useWorkStore(state => state.hydrated);
  const projects = useWorkStore(state => state.projects);
  const activeCodeProjectId = useWorkStore(state => state.activeCodeProjectId);
  const activeCodeSessionId = useWorkStore(state => state.activeCodeSessionId);
  const codeSessionIds = useWorkStore(state => state.codeSessionIds);
  const chats = useWorkStore(state => state.chats);
  const sideTabs = useWorkStore(state => state.sideTabs);
  const sideOpen = useWorkStore(state => state.sideOpen);
  const setSideOpen = useWorkStore(state => state.setSideOpen);
  const setActiveCodeProject = useWorkStore(state => state.setActiveCodeProject);
  const setActiveCodeSession = useWorkStore(state => state.setActiveCodeSession);
  const createCodeSession = useWorkStore(state => state.createCodeSession);
  const openSideTab = useWorkStore(state => state.openSideTab);
  const codeProject = projects.find(project => project.id === activeCodeProjectId) ?? null;
  const filesTab = sideTabs.find(tab => tab.kind === "files") ?? null;
  const codeChat = chats.find(chat => chat.id === activeCodeSessionId) ?? null;
  const streaming = useWorkStore(state => Boolean(activeCodeSessionId && state.streamingIds.includes(activeCodeSessionId)));
  const codeSessions = useMemo(() => codeSessionIds
    .map(id => chats.find(chat => chat.id === id))
    .filter((chat): chat is NonNullable<typeof chat> => Boolean(chat)), [codeSessionIds, chats]);
  const [connectOpen, setConnectOpen] = useState(false);
  const [machines,setMachines]=useState<RegisteredMachineConnection[]>([]);
  const [machineError,setMachineError]=useState("");
  const [selectedMachine,setSelectedMachine]=useState<string|null>(null);
  useEffect(()=>{
    if(!connectOpen)return;
    let active=true;
    setMachineError("");
    listLocalStudioConnections().then(result=>{
      if(!active)return;
      setMachines(result.machines?.items || []);
      if(result.machines?.available!==true)setMachineError("Registered computers are unavailable.");
    }).catch(e=>{if(active)setMachineError(e instanceof Error?e.message:String(e));});
    return ()=>{active=false;};
  },[connectOpen]);
  function openMachineTerminal(machine:RegisteredMachineConnection){
    if(!machine.connection_id)return;
    useTerminalSessionStore.getState().createSession({connectionId:machine.connection_id,instanceId:machine.id,title:machine.name,lane:"local",cwdMode:"machine"});
    openSideTab("terminal",{ephemeral:false,title:"Terminal"});
    setSideOpen(true);
    setConnectOpen(false);
  }

  const [connectNew, setConnectNew] = useState(false);
  const [pendingProject, setPendingProject] = useState<string|null>(null);
  useEffect(() => {
    if (!active || !hydrated || activeCodeSessionId) return;
    createCodeSession();
  }, [active, hydrated, activeCodeSessionId, createCodeSession]);

  const projectOptions = useMemo(() => [...projects].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  }), [projects]);

  const chooseProject = (id: string) => setActiveCodeProject(id || null);
  const newSession = () => {
    createCodeSession();
  };
  const openEnvironmentPicker = () => { setPendingProject(activeCodeProjectId); setSelectedMachine(null); setConnectNew(false); setConnectOpen(true); };

  // Code owns the shared IDE surface while this application is active. Reuse
  // the canonical Files tab state, but keep it out of the global Side Stage.
  useEffect(() => {
    if (!active) return;
    openSideTab("files", { ephemeral: false, title: "Files" }, "workspace");
  }, [active, openSideTab]);

  const headerActions = <div className="code-workspace__header-actions">
    <label className="code-workspace__session-picker">
      <span className="sr-only">Code session</span>
      <select value={activeCodeSessionId ?? ""} onChange={event => setActiveCodeSession(event.target.value)} aria-label="Code session">
        {codeSessions.length ? codeSessions.map(session => <option key={session.id} value={session.id}>{session.title || "New code session"}</option>) : <option value="">New code session</option>}
      </select>
      <ChevronDown aria-hidden="true" />
    </label>
    <IconAction className="code-workspace__header-action code-workspace__header-new-session" variant="secondary" size="icon" label="New code session" onClick={newSession}><Plus className="size-4" /></IconAction>
    <IconAction className="code-workspace__header-action code-workspace__header-side-stage" variant="secondary" size="icon" label={sideOpen ? "Close Side Stage" : "Open Side Stage"} aria-pressed={sideOpen} onClick={() => setSideOpen(!sideOpen)}><PanelRight className="size-4" /></IconAction>
  </div>;

  return (
    <section className="code-workspace" data-code-workspace="true" data-active={active ? "true" : "false"} aria-label="Code workspace">
      <header className="code-workspace__header">
        <div className="code-workspace__header-start">
          <div className="code-workspace__identity"><img src="/brand/agentsam-code.svg" alt="" /><span>Code</span></div>
          <span className="code-workspace__crumb" aria-hidden="true">/</span>
          <span className="code-workspace__current" title={codeProject?.name ?? "New workspace"}>{codeProject?.name ?? "New workspace"}</span>
        </div>
        {headerActions}
      </header>
      <div className="code-workspace__body">
        <main className="code-workspace__ide" aria-label="Code editor and file workspace">
          {active && filesTab ? <FilesStage tab={filesTab} active projectId={activeCodeProjectId} onProjectSelect={chooseProject} hideWorkspacePicker /> : null}
        </main>
        <aside className="code-workspace__assistant" aria-label="Ask AgentSam">
          <div className="code-workspace__assistant-heading">
            <span>Ask AgentSam</span>
            <small>Code agent</small>
          </div>
          <div className="code-workspace__start">
            {codeChat?.messages.length || streaming ? <div className="code-workspace__start-thread"><MessageList messages={codeChat?.messages ?? []} chatId={activeCodeSessionId!} streaming={streaming} /></div> : null}
            {!codeChat?.messages.length && !streaming ? <div className="code-workspace__hero">
              <span className="code-workspace__cloud" aria-hidden="true" />
              <h1>What should we build{codeProject ? <> in <u>{codeProject.name}</u></> : null}?</h1>
            </div> : null}
            <div className="code-workspace__start-composer">
              <div className="code-workspace__context-row">
                <DropdownMenu open={connectOpen} onOpenChange={open => { if (open) openEnvironmentPicker(); else setConnectOpen(false); }}>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className="code-workspace__context-chip">
                  <Laptop aria-hidden="true" />
                  <span>{codeProject ? codeProject.name : "Choose environment"}</span>
                    <ChevronDown aria-hidden="true" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="top" align="start" className="code-workspace__connect-menu" onCloseAutoFocus={event => event.preventDefault()}>
                    <div className="code-workspace__connect-menu-heading">
                      <strong>Choose environment</strong>
                      <span>Select an authorized project for this Code session.</span>
                    </div>
                    <div className="code-environment-machines" aria-label="Registered environments">
                      <button type="button" className="code-environment-machine" aria-pressed={selectedMachine===null} onClick={()=>setSelectedMachine(null)}>Workspaces</button>
                      {machines.map(machine=><button type="button" key={machine.connection_id || machine.id} className="code-environment-machine" aria-pressed={selectedMachine===(machine.connection_id || machine.id)} onClick={()=>setSelectedMachine(machine.connection_id || machine.id)}><Laptop size={16}/><span>{machine.name}</span><small>{machine.health_status || "Unknown"}</small></button>)}
                    </div>
                    {machineError&&<p role="status" className="text-sm text-muted-foreground">{machineError}</p>}
                    {selectedMachine!==null ? <div className="code-workspace__environment-list">
                      {machines.filter(machine=>(machine.connection_id||machine.id)===selectedMachine).map(machine=><div className="p-3" key={machine.connection_id||machine.id}><strong>{machine.name}</strong><p className="text-sm text-muted-foreground">Open the registered computer's terminal to access its own workspace. Remote Code project binding is not available yet.</p><button type="button" className="code-workspace__confirm" disabled={!machine.connection_id} onClick={()=>openMachineTerminal(machine)}>Open terminal</button></div>)}
                    </div> : <>
                      <div className="code-workspace__environment-list">
                        <button className="code-workspace__environment-row" type="button" onClick={()=>setPendingProject(null)}><FolderOpen/>Work without a folder {pendingProject===null ? <span className="ml-auto">✓</span>:null}</button>
                        {projectOptions.map(project=><button className="code-workspace__environment-row" type="button" key={project.id} onClick={()=>setPendingProject(project.id)}><FolderOpen/><span className="truncate">{project.name}</span>{pendingProject===project.id ? <span className="ml-auto">✓</span>:null}</button>)}
                      </div>
                      <button type="button" className="code-workspace__context-chip" onClick={()=>setConnectNew(value=>!value)}>Connect another workspace</button>
                      {connectNew ? <WorkspaceGate project={null} force application="code" onProjectSelect={id => { setPendingProject(id); setConnectNew(false); }} /> : null}
                      <button type="button" className="code-workspace__confirm" onClick={()=>{chooseProject(pendingProject || "");setConnectOpen(false);}}>Confirm selection</button>
                    </>}
                  </DropdownMenuContent>
                </DropdownMenu>
                {codeProject?.kind === "filesystem" ? <span className="code-workspace__branch"><Laptop aria-hidden="true" />Work locally</span> : null}
                {codeProject?.kind==="filesystem" ? <CodeBranchPicker key={codeProject.id} project={codeProject}/> : null}
              </div>
              {codeChat ? <Composer targetId={codeChat.id} targetKind="chat" workMode codeMode showWorkShortcuts={false} placeholder="Ask AgentSam…" /> : null}
            </div>
          </div>
        </aside>
      </div>

    </section>
  );
}
