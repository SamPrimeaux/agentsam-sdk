import { useEffect, useMemo, useState } from "react";
import { ChevronDown, FolderOpen, GitBranch, Laptop, PanelRight, Plus } from "lucide-react";
import { Composer } from "@/components/workbench/composer";
import { CodeBranchPicker } from "./code-branch-picker";
import { MessageList } from "@/components/workbench/thread";
import { WorkspaceGate } from "@/components/workbench/workspace-gate";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useWorkStore } from "@/lib/work/store";
import { IconAction } from "@/components/ui/icon-action";
import "./code-workspace.css";

type Props = { active?: boolean };

/**
 * Code is a first-class application environment, not an AgentSam chat mode or
 * a Files tab. It owns its own project and session context while sharing the
 * canonical filesystem/Monaco/terminal host and the shell's persistent Side Stage.
 */
export function CodeWorkspace({ active = true }: Props) {
  const hydrated = useWorkStore(state => state.hydrated);
  const projects = useWorkStore(state => state.projects);
  const activeCodeProjectId = useWorkStore(state => state.activeCodeProjectId);
  const activeCodeSessionId = useWorkStore(state => state.activeCodeSessionId);
  const codeSessionIds = useWorkStore(state => state.codeSessionIds);
  const chats = useWorkStore(state => state.chats);
  const sideOpen = useWorkStore(state => state.sideOpen);
  const setSideOpen = useWorkStore(state => state.setSideOpen);
  const setActiveCodeProject = useWorkStore(state => state.setActiveCodeProject);
  const setActiveCodeSession = useWorkStore(state => state.setActiveCodeSession);
  const createCodeSession = useWorkStore(state => state.createCodeSession);
  const openSideTab = useWorkStore(state => state.openSideTab);
  const codeProject = projects.find(project => project.id === activeCodeProjectId) ?? null;
  const codeChat = chats.find(chat => chat.id === activeCodeSessionId) ?? null;
  const streaming = useWorkStore(state => Boolean(activeCodeSessionId && state.streamingIds.includes(activeCodeSessionId)));
  const codeSessions = useMemo(() => codeSessionIds
    .map(id => chats.find(chat => chat.id === id))
    .filter((chat): chat is NonNullable<typeof chat> => Boolean(chat)), [codeSessionIds, chats]);

  const [connectOpen, setConnectOpen] = useState(false);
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
  const openEnvironmentPicker = () => { setPendingProject(activeCodeProjectId); setConnectNew(false); setConnectOpen(true); };

  return (
    <section className="code-workspace" data-code-workspace="true" data-active={active ? "true" : "false"} aria-label="Code workspace">
      <header className="code-workspace__header">
        <div className="code-workspace__header-start">
          <div className="code-workspace__identity">
            <img src="/brand/agentsam-code.svg" alt="" />
            <span>Code</span>
          </div>
          <span className="code-workspace__crumb" aria-hidden="true">/</span>
          <span className="code-workspace__current" title={codeProject?.name ?? "New workspace"}>{codeProject?.name ?? "New workspace"}</span>
        </div>
        <div className="code-workspace__header-actions">
          <label className="code-workspace__session-picker">
            <span className="sr-only">Code session</span>
            <select value={activeCodeSessionId ?? ""} onChange={event => setActiveCodeSession(event.target.value)} aria-label="Code session">
              {codeSessions.length ? codeSessions.map(session => <option key={session.id} value={session.id}>{session.title || "New code session"}</option>) : <option value="">New code session</option>}
            </select>
            <ChevronDown aria-hidden="true" />
          </label>
          <IconAction label="New code session" onClick={newSession}><Plus className="size-4" /></IconAction>
          <IconAction label="Open files" onClick={() => openSideTab("files", { ephemeral: false, title: "Files" })}><FolderOpen className="size-4" /></IconAction>
          <IconAction label={sideOpen ? "Close Side Stage" : "Open Side Stage"} aria-pressed={sideOpen} onClick={() => setSideOpen(!sideOpen)}><PanelRight className="size-4" /></IconAction>
        </div>
      </header>

      <div className="code-workspace__body">
          <div className="code-workspace__start">
            {codeChat?.messages.length || streaming ? <div className="code-workspace__start-thread"><MessageList messages={codeChat?.messages ?? []} chatId={activeCodeSessionId!} streaming={streaming} /></div> : null}
            {!codeChat?.messages.length && !streaming ? <div className="code-workspace__hero">
              <span className="code-workspace__cloud" aria-hidden="true" />
              <h1>What should we build{codeProject ? <> in <u>{codeProject.name}</u></> : null}?</h1>
            </div> : null}
            <div className="code-workspace__start-composer">
              <div className="code-workspace__context-row">
                <button type="button" className="code-workspace__context-chip" onClick={openEnvironmentPicker}>
                  <Laptop aria-hidden="true" />
                  <span>{codeProject ? codeProject.name : "Choose environment"}</span>
                  <ChevronDown aria-hidden="true" />
                </button>
                {codeProject?.kind === "filesystem" ? <span className="code-workspace__branch"><Laptop aria-hidden="true" />Work locally</span> : null}
                {codeProject?.kind==="filesystem" ? <CodeBranchPicker key={codeProject.id} project={codeProject}/> : null}
              </div>
              {codeChat ? <Composer targetId={codeChat.id} targetKind="chat" workMode codeMode showWorkShortcuts={false} placeholder="Ask AgentSam…" /> : null}
            </div>
          </div>
      </div>

      <Dialog open={connectOpen} onOpenChange={setConnectOpen}>
        <DialogContent className="code-workspace__connect-dialog">
          <DialogTitle>Choose environment</DialogTitle>
          <DialogDescription>Select an authorized project for this Code session.</DialogDescription>
          <div className="code-workspace__environment-list">
            <button className="code-workspace__environment-row" type="button" onClick={()=>setPendingProject(null)}><FolderOpen/>Work without a folder {pendingProject===null ? <span className="ml-auto">✓</span>:null}</button>
            {projectOptions.map(project=><button className="code-workspace__environment-row" type="button" key={project.id} onClick={()=>setPendingProject(project.id)}><FolderOpen/><span className="truncate">{project.name}</span>{pendingProject===project.id ? <span className="ml-auto">✓</span>:null}</button>)}
          </div>
          <button type="button" className="code-workspace__context-chip" onClick={()=>setConnectNew(value=>!value)}>Connect another workspace</button>
          {connectNew ? <WorkspaceGate project={null} force application="code" onProjectSelect={id => { setPendingProject(id); setConnectNew(false); }} /> : null}
          <button type="button" className="code-workspace__confirm" onClick={()=>{chooseProject(pendingProject || "");setConnectOpen(false);}}>Confirm selection</button>
        </DialogContent>
      </Dialog>
    </section>
  );
}
