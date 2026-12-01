import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, FolderOpen, Laptop, Maximize2, PanelRight, Plus } from "lucide-react";
import { Composer } from "@/components/workbench/composer";
import { CodeBranchPicker } from "./code-branch-picker";
import { MessageList } from "@/components/workbench/thread";
import { WorkspaceGate } from "@/components/workbench/workspace-gate";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkStore } from "@/lib/work/store";
import { IconAction } from "@/components/ui/icon-action";
import "./code-workspace.css";

type Props = { active?: boolean };

/**
 * Code is an agentic workspace, not a permanently open editor.
 * Conversation and the Ask AgentSam composer are the primary canvas.
 * Files, Monaco, terminal, browser, previews and diffs open in the shared Side Stage.
 */
export function CodeWorkspace({ active = true }: Props) {
  const hydrated = useWorkStore(state => state.hydrated);
  const projects = useWorkStore(state => state.projects);
  const activeCodeProjectId = useWorkStore(state => state.activeCodeProjectId);
  const activeCodeSessionId = useWorkStore(state => state.activeCodeSessionId);
  const codeSessionIds = useWorkStore(state => state.codeSessionIds);
  const chats = useWorkStore(state => state.chats);
  const sideOpen = useWorkStore(state => state.sideOpen);
  const sideFocused = useWorkStore(state => state.sideFocused);
  const setSideOpen = useWorkStore(state => state.setSideOpen);
  const setSideFocused = useWorkStore(state => state.setSideFocused);
  const setActiveCodeProject = useWorkStore(state => state.setActiveCodeProject);
  const setActiveCodeSession = useWorkStore(state => state.setActiveCodeSession);
  const createCodeSession = useWorkStore(state => state.createCodeSession);
  const openSideTab = useWorkStore(state => state.openSideTab);

  const codeProject = projects.find(project => project.id === activeCodeProjectId) ?? null;
  const codeChat = chats.find(chat => chat.id === activeCodeSessionId) ?? null;
  const streaming = useWorkStore(state => Boolean(activeCodeSessionId && state.streamingIds.includes(activeCodeSessionId)));

  const codeSessions = useMemo(() => codeSessionIds
    .map(id => chats.find(chat => chat.id === id))
    .filter((chat): chat is NonNullable<typeof chat> => Boolean(chat))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)), [codeSessionIds, chats]);
  const recentSessions = useMemo(() => codeSessions
    .filter(session => session.id !== activeCodeSessionId && session.messages.some(message => message.role === "user"))
    .slice(0, 4), [codeSessions, activeCodeSessionId]);
  const projectOptions = useMemo(() => [...projects].sort((a, b) =>
    Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt || 0) - (a.updatedAt || 0)), [projects]);
  const filesystemProjects = projectOptions.filter(project => project.kind === "filesystem");
  const scratchProjects = projectOptions.filter(project => project.kind !== "filesystem");
  const showThread = Boolean(codeChat?.messages.some(message => message.role === "user") || streaming);

  const [connectOpen, setConnectOpen] = useState(false);
  const [connectNew, setConnectNew] = useState(false);
  const [pendingProject, setPendingProject] = useState<string | null>(activeCodeProjectId);

  useEffect(() => {
    if (!active || !hydrated || activeCodeSessionId) return;
    createCodeSession();
  }, [active, hydrated, activeCodeSessionId, createCodeSession]);

  function chooseProject(id: string | null) {
    setActiveCodeProject(id);
    setConnectOpen(false);
    setConnectNew(false);
  }

  function toggleSideStage() {
    if (sideOpen) {
      setSideOpen(false);
      setSideFocused(false);
      return;
    }
    setSideOpen(true);
  }

  function toggleFullView() {
    if (!sideOpen) setSideOpen(true);
    setSideFocused(!sideFocused);
  }

  function openNewTab() {
    openSideTab("newtab", { ephemeral: false, title: "New tab" });
    setSideOpen(true);
  }

  return (
    <section
      className="code-workspace"
      data-code-workspace="true"
      data-active={active ? "true" : "false"}
      data-code-primary="conversation"
      data-side-open={sideOpen ? "true" : "false"}
      aria-label="Code workspace"
    >
      <header className="code-workspace__header" aria-label="Code workspace controls">
        <div className="code-workspace__header-actions">
          <IconAction
            className="code-workspace__header-action"
            label={sideOpen ? "Hide tabs" : "Show tabs"}
            aria-pressed={sideOpen}
            onClick={toggleSideStage}
          >
            <PanelRight aria-hidden="true" />
          </IconAction>
          <IconAction
            className="code-workspace__header-action"
            label={sideFocused ? "Exit full view" : "Full view"}
            aria-pressed={sideFocused}
            onClick={toggleFullView}
          >
            <Maximize2 aria-hidden="true" />
          </IconAction>
          <IconAction
            className="code-workspace__header-action code-workspace__new-tab"
            label="New tab"
            onClick={openNewTab}
          >
            <Plus aria-hidden="true" />
          </IconAction>
        </div>
      </header>

      <div className="code-workspace__body">
        <div className="code-workspace__start">
          {showThread ? (
            <div className="code-workspace__start-thread">
              <MessageList
                messages={codeChat?.messages ?? []}
                chatId={activeCodeSessionId!}
                streaming={streaming}
                projectId={activeCodeProjectId}
                showOutputs
              />
            </div>
          ) : (
            <div className="code-workspace__hero">
              <span className="code-workspace__cloud" aria-hidden="true" />
              <h1>What should we build{codeProject ? ` in ${codeProject.name}` : ""}?</h1>
              <p>Code · Build · Integrate · Automate · Deploy</p>
            </div>
          )}

          {!showThread && recentSessions.length ? (
            <section className="code-workspace__recent" aria-label="Recent engineering sessions">
              <div className="code-workspace__recent-heading">Recent engineering sessions</div>
              <div className="code-workspace__recent-list">
                {recentSessions.map(session => (
                  <button
                    type="button"
                    key={session.id}
                    className="code-workspace__recent-item"
                    onClick={() => setActiveCodeSession(session.id)}
                    title={session.title || "Open Code session"}
                  >
                    <span className="code-workspace__recent-mark" aria-hidden="true" />
                    <span className="code-workspace__recent-title">{session.title || "Untitled session"}</span>
                    <span className="code-workspace__recent-open">Open</span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          <div className="code-workspace__start-composer">
            <div className="code-workspace__context-row">
              <DropdownMenu
                open={connectOpen}
                onOpenChange={open => {
                  setConnectOpen(open);
                  if (open) setPendingProject(activeCodeProjectId);
                  else setConnectNew(false);
                }}
              >
                <DropdownMenuTrigger asChild>
                  <button type="button" className="code-workspace__context-chip" aria-label="Choose where AgentSam works">
                    <Laptop aria-hidden="true" />
                    <span className="code-workspace__work-in-label">Work in</span>
                    <span className="code-workspace__work-in-project">{codeProject?.name || "Choose workspace"}</span>
                    <ChevronDown aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side="top"
                  align="start"
                  className="code-workspace__connect-menu"
                  onCloseAutoFocus={event => event.preventDefault()}
                >
                  <div className="code-workspace__connect-menu-heading">
                    <strong>Work in</strong>
                    <span>Choose the workspace AgentSam can use for files and terminal work.</span>
                  </div>

                  <div className="code-workspace__environment-list">
                    <div className="code-workspace__environment-section">Local workspaces · AgentSam host</div>
                    {filesystemProjects.length ? filesystemProjects.map(project => (
                      <button
                        type="button"
                        key={project.id}
                        className="code-workspace__environment-row"
                        data-selected={pendingProject === project.id ? "true" : "false"}
                        onClick={() => setPendingProject(project.id)}
                        title={project.workspaceRoot || project.cwd}
                      >
                        <FolderOpen aria-hidden="true" />
                        <span className="code-workspace__environment-copy">
                          <span>{project.name}</span>
                          <small>{project.workspaceRoot || project.cwd || "Local workspace"}</small>
                        </span>
                        {pendingProject === project.id ? <Check className="code-workspace__selected-mark" aria-hidden="true" /> : null}
                      </button>
                    )) : (
                      <p className="code-workspace__environment-empty">No local workspace has been connected yet.</p>
                    )}

                    {scratchProjects.length ? (
                      <>
                        <div className="code-workspace__environment-section">Scratch projects</div>
                        {scratchProjects.map(project => (
                          <button
                            type="button"
                            key={project.id}
                            className="code-workspace__environment-row"
                            data-selected={pendingProject === project.id ? "true" : "false"}
                            onClick={() => setPendingProject(project.id)}
                          >
                            <FolderOpen aria-hidden="true" />
                            <span className="code-workspace__environment-copy">
                              <span>{project.name}</span>
                              <small>Browser-based project</small>
                            </span>
                            {pendingProject === project.id ? <Check className="code-workspace__selected-mark" aria-hidden="true" /> : null}
                          </button>
                        ))}
                      </>
                    ) : null}

                    <button
                      type="button"
                      className="code-workspace__environment-row"
                      data-selected={pendingProject === null ? "true" : "false"}
                      onClick={() => setPendingProject(null)}
                    >
                      <FolderOpen aria-hidden="true" />
                      <span className="code-workspace__environment-copy">
                        <span>Work without a folder</span>
                        <small>Start with a new task and choose a workspace later</small>
                      </span>
                      {pendingProject === null ? <Check className="code-workspace__selected-mark" aria-hidden="true" /> : null}
                    </button>
                  </div>

                  <button
                    type="button"
                    className="code-workspace__connect-workspace"
                    onClick={() => setConnectNew(value => !value)}
                  >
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
                  <button
                    type="button"
                    className="code-workspace__confirm"
                    onClick={() => chooseProject(pendingProject)}
                  >
                    Use workspace
                  </button>
                </DropdownMenuContent>
              </DropdownMenu>

              {codeProject?.kind === "filesystem" ? (
                <>
                  <span className="code-workspace__runtime-chip" title="Uses the authorized AgentSam local filesystem and terminal host">
                    <Laptop aria-hidden="true" />
                    AgentSam local host
                  </span>
                  <CodeBranchPicker key={codeProject.id} project={codeProject} />
                </>
              ) : codeProject ? (
                <span className="code-workspace__runtime-chip">Scratch project</span>
              ) : null}
            </div>

            <div className="code-workspace__composer-label">Ask AgentSam</div>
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
            ) : (
              <div className="code-workspace__loading" role="status">Preparing your Code session…</div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
