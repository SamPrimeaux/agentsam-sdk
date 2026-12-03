import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, ArrowRight, Check, ChevronDown, FolderOpen, Laptop,
  Maximize2, Minimize2, PanelRight, PanelRightClose, Plus,
} from "lucide-react";
import { Composer } from "@/components/workbench/composer";
import { MessageList } from "@/components/workbench/thread";
import { WorkspaceGate } from "@/components/workbench/workspace-gate";
import { CodeBranchPicker } from "./code-branch-picker";
import { FilesStage } from "./files";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconAction } from "@/components/ui/icon-action";
import { useWorkStore } from "@/lib/work/store";
import { projectNeedsConnection } from "@/lib/work/workspace-restore";
import "./code-workspace.css";

type Props = {
  active?: boolean;
  onSideStageToggle?: () => void;
};

type WorkspaceProject = ReturnType<typeof useWorkStore.getState>["projects"][number];

function CodeWorkspacePicker({ project, projects, activeProjectId, onProjectSelect }: {
  project: WorkspaceProject | null;
  projects: WorkspaceProject[];
  activeProjectId: string | null;
  onProjectSelect: (id: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [connectNew, setConnectNew] = useState(false);
  const [pendingProject, setPendingProject] = useState<string | null>(activeProjectId);
  const projectOptions = useMemo(() => [...projects].sort((a, b) =>
    Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt || 0) - (a.updatedAt || 0)), [projects]);
  const filesystemProjects = projectOptions.filter(item => item.kind === "filesystem");
  const scratchProjects = projectOptions.filter(item => item.kind !== "filesystem");

  return (
    <DropdownMenu open={open} onOpenChange={next => {
      setOpen(next);
      if (next) setPendingProject(activeProjectId);
      else setConnectNew(false);
    }}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="code-workspace__context-chip"
          aria-label={project ? `Workspace: ${project.name}` : "Select workspace"}
          title={project ? `Workspace: ${project.name}` : "Select workspace"}
          data-has-project={project ? "true" : "false"}
        >
          <FolderOpen aria-hidden="true" />
          <span className="code-workspace__workspace-name">{project?.name ?? "Select workspace"}</span>
          <ChevronDown aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="bottom"
        align="start"
        className="code-workspace__connect-menu"
        onCloseAutoFocus={event => event.preventDefault()}
      >
        <div className="code-workspace__connect-menu-heading">
          <strong>Workspace</strong>
          <span>Select the repository or folder for this Code session.</span>
        </div>
        <div className="code-workspace__environment-list">
          <div className="code-workspace__environment-section">Local workspaces · AgentSam host</div>
          {filesystemProjects.length ? filesystemProjects.map(item => (
            <button
              type="button"
              key={item.id}
              className="code-workspace__environment-row"
              data-selected={pendingProject === item.id ? "true" : "false"}
              onClick={() => setPendingProject(item.id)}
              title={item.workspaceRoot || item.cwd}
            >
              <FolderOpen aria-hidden="true" />
              <span className="code-workspace__environment-copy">
                <span>{item.name}</span>
                <small>{item.workspaceRoot || item.cwd || "Local workspace"}</small>
              </span>
              {pendingProject === item.id ? <Check className="code-workspace__selected-mark" aria-hidden="true" /> : null}
            </button>
          )) : <p className="code-workspace__environment-empty">No local workspace has been connected yet.</p>}

          {scratchProjects.length ? <>
            <div className="code-workspace__environment-section">Scratch projects</div>
            {scratchProjects.map(item => (
              <button
                type="button"
                key={item.id}
                className="code-workspace__environment-row"
                data-selected={pendingProject === item.id ? "true" : "false"}
                onClick={() => setPendingProject(item.id)}
              >
                <FolderOpen aria-hidden="true" />
                <span className="code-workspace__environment-copy">
                  <span>{item.name}</span>
                  <small>Browser-based project</small>
                </span>
                {pendingProject === item.id ? <Check className="code-workspace__selected-mark" aria-hidden="true" /> : null}
              </button>
            ))}
          </> : null}

          <button
            type="button"
            className="code-workspace__environment-row"
            data-selected={pendingProject === null ? "true" : "false"}
            onClick={() => setPendingProject(null)}
          >
            <FolderOpen aria-hidden="true" />
            <span className="code-workspace__environment-copy">
              <span>Work without a folder</span>
              <small>Start a task and choose a workspace later</small>
            </span>
            {pendingProject === null ? <Check className="code-workspace__selected-mark" aria-hidden="true" /> : null}
          </button>
        </div>
        <button type="button" className="code-workspace__connect-workspace" onClick={() => setConnectNew(value => !value)}>
          {connectNew ? "Cancel workspace connection" : "Connect a local workspace"}
        </button>
        {connectNew ? (
          <WorkspaceGate
            project={null}
            force
            application="code"
            onProjectSelect={id => {
              setPendingProject(id);
              setConnectNew(false);
            }}
          />
        ) : null}
        <button type="button" className="code-workspace__confirm" onClick={() => {
          onProjectSelect(pendingProject);
          setOpen(false);
          setConnectNew(false);
        }}>Use workspace</button>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CodeToolbarContext({ project, projects, activeProjectId, onProjectSelect, sideStageOpen, onSideStageToggle }: {
  project: WorkspaceProject | null;
  projects: WorkspaceProject[];
  activeProjectId: string | null;
  onProjectSelect: (id: string | null) => void;
  sideStageOpen: boolean;
  onSideStageToggle?: () => void;
}) {
  return (
    <div className="code-workspace__toolbar-context">
      <IconAction
        label={sideStageOpen ? "Close AgentSam workspace" : "Open AgentSam workspace"}
        hint="Toggle AgentSam Side Stage"
        disabled={!onSideStageToggle}
        onClick={onSideStageToggle}
      >
        {sideStageOpen ? <PanelRightClose size={16} aria-hidden="true" /> : <PanelRight size={16} aria-hidden="true" />}
      </IconAction>
      <CodeWorkspacePicker project={project} projects={projects} activeProjectId={activeProjectId} onProjectSelect={onProjectSelect} />
      {project?.kind === "filesystem" ? (
        <>
          <span className="code-workspace__runtime-chip" title="Uses the authorized AgentSam local filesystem and terminal host">
            <Laptop aria-hidden="true" />AgentSam local host
          </span>
          <CodeBranchPicker key={project.id} project={project} />
        </>
      ) : project ? <span className="code-workspace__runtime-chip">Scratch project</span> : null}
    </div>
  );
}

function CodeFullscreenControl({ fullscreen, onToggle }: { fullscreen: boolean; onToggle: () => void }) {
  return (
    <IconAction label={fullscreen ? "Exit full view" : "Enter full view"} hint={fullscreen ? "Restore split workspace" : "Expand editor workspace"} onClick={onToggle}>
      {fullscreen ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
    </IconAction>
  );
}

/** Main Code canvas: the existing IDE is primary; AgentSam remains in the shared Side Stage. */
export function CodeWorkspace({ active = true, onSideStageToggle }: Props) {
  const hydrated = useWorkStore(state => state.hydrated);
  const projects = useWorkStore(state => state.projects);
  const activeCodeProjectId = useWorkStore(state => state.activeCodeProjectId);
  const activeCodeSessionId = useWorkStore(state => state.activeCodeSessionId);
  const chats = useWorkStore(state => state.chats);
  const sideStageOpen = useWorkStore(state => state.sideOpen);
  const setActiveCodeProject = useWorkStore(state => state.setActiveCodeProject);
  const createCodeSession = useWorkStore(state => state.createCodeSession);
  const codeProject = projects.find(project => project.id === activeCodeProjectId) ?? null;
  const codeChat = chats.find(chat => chat.id === activeCodeSessionId) ?? null;
  const [editorFullscreen, setEditorFullscreen] = useState(false);
  const [fullscreenComposerMinimized, setFullscreenComposerMinimized] = useState(false);

  useEffect(() => {
    if (!active || !hydrated || activeCodeSessionId) return;
    createCodeSession();
  }, [active, hydrated, activeCodeSessionId, createCodeSession]);

  useEffect(() => {
    if (!editorFullscreen) setFullscreenComposerMinimized(false);
  }, [editorFullscreen]);

  useEffect(() => {
    if (!editorFullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setEditorFullscreen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editorFullscreen]);

  const editorStateKey = `code:${activeCodeSessionId ?? "default"}:${activeCodeProjectId ?? "no-project"}`;
  const toolbarContextAddon = (
    <CodeToolbarContext
      project={codeProject}
      projects={projects}
      activeProjectId={activeCodeProjectId}
      onProjectSelect={setActiveCodeProject}
      sideStageOpen={sideStageOpen}
      onSideStageToggle={onSideStageToggle}
    />
  );
  const toolbarActionsAddon = <CodeFullscreenControl fullscreen={editorFullscreen} onToggle={() => setEditorFullscreen(value => !value)} />;
  const showFallbackToolbar = !codeProject || projectNeedsConnection(codeProject);

  return (
    <section
      className="code-workspace"
      data-code-workspace="true"
      data-active={active ? "true" : "false"}
      data-code-primary="editor"
      data-editor-fullscreen={editorFullscreen ? "true" : "false"}
      aria-label="Code editor workspace"
    >
      {showFallbackToolbar ? (
        <div className="code-workspace__fallback-toolbar">
          {toolbarContextAddon}
          <div className="code-workspace__fallback-actions">
            <IconAction label="New workspace tab" hint="Create a new Code session" onClick={() => createCodeSession()}>
              <Plus size={16} aria-hidden="true" />
            </IconAction>
            {toolbarActionsAddon}
          </div>
        </div>
      ) : null}
      <div className="code-workspace__body">
        <FilesStage
          key={editorStateKey}
          active={active}
          projectId={activeCodeProjectId}
          onProjectSelect={setActiveCodeProject}
          codeMode
          editorStateKey={editorStateKey}
          onNewWorkspaceTab={createCodeSession}
          toolbarContextAddon={toolbarContextAddon}
          toolbarActionsAddon={toolbarActionsAddon}
          explorerSide="right"
        />
      </div>
      {editorFullscreen && codeChat ? (
        <div className="code-workspace__fullscreen-assistant" data-minimized={fullscreenComposerMinimized ? "true" : "false"}>
          {fullscreenComposerMinimized ? (
            <button type="button" className="code-workspace__fullscreen-assistant-pill" onClick={() => setFullscreenComposerMinimized(false)}>
              <span>AgentSam</span><Maximize2 size={14} aria-hidden="true" />
            </button>
          ) : (
            <div className="code-workspace__fullscreen-assistant-panel">
              <header>
                <span>AgentSam</span>
                <button type="button" aria-label="Minimize composer without closing conversation" title="Minimize composer" onClick={() => setFullscreenComposerMinimized(true)}>
                  <Minimize2 size={14} aria-hidden="true" />
                </button>
              </header>
              <Composer
                targetId={codeChat.id}
                targetKind="chat"
                workMode
                codeMode
                showWorkShortcuts={false}
                placeholder="Build, repair, or review something..."
                contextLabel="Code"
              />
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

/** Full AgentSam conversation shown in the shared right-side Side Stage. */
export function CodeAssistantPane() {
  const activeCodeProjectId = useWorkStore(state => state.activeCodeProjectId);
  const activeCodeSessionId = useWorkStore(state => state.activeCodeSessionId);
  const codeSessionIds = useWorkStore(state => state.codeSessionIds);
  const chats = useWorkStore(state => state.chats);
  const setActiveCodeSession = useWorkStore(state => state.setActiveCodeSession);
  const streaming = useWorkStore(state => Boolean(activeCodeSessionId && state.streamingIds.includes(activeCodeSessionId)));
  const codeChat = chats.find(chat => chat.id === activeCodeSessionId) ?? null;
  const activeIndex = activeCodeSessionId ? codeSessionIds.indexOf(activeCodeSessionId) : -1;
  const previousSessionId = activeIndex >= 0 ? codeSessionIds[activeIndex + 1] ?? null : null;
  const nextSessionId = activeIndex > 0 ? codeSessionIds[activeIndex - 1] ?? null : null;
  const showThread = Boolean(codeChat?.messages.some(message => message.role === "user") || streaming);

  return (
    <section className="code-assistant-pane" aria-label="AgentSam Code conversation">
      <header className="code-assistant-pane__header">
        <IconAction label="Previous Code session" disabled={!previousSessionId} onClick={() => previousSessionId && setActiveCodeSession(previousSessionId)}>
          <ArrowLeft size={16} aria-hidden="true" />
        </IconAction>
        <IconAction label="Next Code session" disabled={!nextSessionId} onClick={() => nextSessionId && setActiveCodeSession(nextSessionId)}>
          <ArrowRight size={16} aria-hidden="true" />
        </IconAction>
        <div className="code-assistant-pane__title" title={codeChat?.title ?? "AgentSam"}>{codeChat?.title ?? "AgentSam"}</div>
      </header>
      <div className="code-assistant-pane__messages">
        {showThread && codeChat ? (
          <MessageList messages={codeChat.messages} chatId={codeChat.id} streaming={streaming} projectId={activeCodeProjectId} showOutputs />
        ) : (
          <div className="code-assistant-pane__hero">
            <span className="code-workspace__cloud" aria-hidden="true" />
            <strong>What should we build?</strong>
            <span>Plan, code, test and ship from one workspace.</span>
          </div>
        )}
      </div>
      <div className="code-assistant-pane__composer">
        {codeChat ? (
          <Composer
            targetId={codeChat.id}
            targetKind="chat"
            workMode
            codeMode
            showWorkShortcuts={false}
            placeholder="Build, repair, or review something..."
            contextLabel="Code"
          />
        ) : <div className="code-workspace__loading" role="status">Preparing your Code session…</div>}
      </div>
    </section>
  );
}
