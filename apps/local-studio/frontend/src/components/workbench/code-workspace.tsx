import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, FolderOpen, Laptop, SquarePen } from "lucide-react";
import { IconAction } from "@/components/ui/icon-action";
import { Composer } from "@/components/workbench/composer";
import { CodeBranchPicker } from "./code-branch-picker";
import { MessageList } from "@/components/workbench/thread";
import { WorkspaceGate } from "@/components/workbench/workspace-gate";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkStore } from "@/lib/work/store";
import "./code-workspace.css";

type Props = { active?: boolean };

/**
 * Code is an agentic workspace, not a permanently open editor.
 * Conversation and the shared composer are the primary canvas.
 * Files, Monaco, terminal, browser, previews and diffs open in the shared Side Stage.
 */
export function CodeWorkspace({ active = true }: Props) {
  const hydrated = useWorkStore(state => state.hydrated);
  const projects = useWorkStore(state => state.projects);
  const activeCodeProjectId = useWorkStore(state => state.activeCodeProjectId);
  const activeCodeSessionId = useWorkStore(state => state.activeCodeSessionId);
  const codeSessionIds = useWorkStore(state => state.codeSessionIds);
  const chats = useWorkStore(state => state.chats);
  const setActiveCodeSession = useWorkStore(state => state.setActiveCodeSession);
  const setActiveCodeProject = useWorkStore(state => state.setActiveCodeProject);
  const sideTabs = useWorkStore(state => state.sideTabs);
  const openSideTab = useWorkStore(state => state.openSideTab);
  const setActiveSideTab = useWorkStore(state => state.setActiveSideTab);
  const setSideOpen = useWorkStore(state => state.setSideOpen);
  const createCodeSession = useWorkStore(state => state.createCodeSession);

  const codeProject = projects.find(project => project.id === activeCodeProjectId) ?? null;
  const codeChat = chats.find(chat => chat.id === activeCodeSessionId) ?? null;
  const streaming = useWorkStore(state => Boolean(activeCodeSessionId && state.streamingIds.includes(activeCodeSessionId)));
  const activeCodeSessionIndex = activeCodeSessionId ? codeSessionIds.indexOf(activeCodeSessionId) : -1;
  const previousCodeSessionId = activeCodeSessionIndex >= 0 ? codeSessionIds[activeCodeSessionIndex + 1] ?? null : null;
  const nextCodeSessionId = activeCodeSessionIndex > 0 ? codeSessionIds[activeCodeSessionIndex - 1] ?? null : null;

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
    if (id) {
      const filesTab = sideTabs.find(tab => tab.kind === "files" && !tab.url?.startsWith("/template-draft?"));
      if (filesTab) setActiveSideTab(filesTab.id);
      else openSideTab("files", { title: "Files", ephemeral: false });
      setSideOpen(true);
    }
  }

  return (
    <section
      className="code-workspace"
      data-code-workspace="true"
      data-active={active ? "true" : "false"}
      data-code-primary="conversation"
      aria-label="Code workspace"
    >
      <header className="code-workspace__header" aria-label="Code conversation navigation">
        <div className="code-workspace__header-leading">
          <IconAction label="Previous code session" hint="Previous code session" disabled={!previousCodeSessionId}
            onClick={() => previousCodeSessionId && setActiveCodeSession(previousCodeSessionId)}>
            <ArrowLeft size={17} aria-hidden="true" />
          </IconAction>
          <IconAction label="Next code session" hint="Next code session" disabled={!nextCodeSessionId}
            onClick={() => nextCodeSessionId && setActiveCodeSession(nextCodeSessionId)}>
            <ArrowRight size={17} aria-hidden="true" />
          </IconAction>
          <IconAction label="New code session" hint="New code session" onClick={() => createCodeSession()}>
            <SquarePen size={18} aria-hidden="true" />
          </IconAction>
          <div className="code-workspace__header-title" title={codeChat?.title ?? "Code"}>
            {codeChat?.title ?? "Code"}
          </div>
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
                  <button
                    type="button"
                    className="code-workspace__context-chip"
                    aria-label={codeProject ? `Workspace: ${codeProject.name}` : "Select workspace"}
                    title={codeProject ? `Workspace: ${codeProject.name}` : "Select workspace"}
                    data-has-project={codeProject ? "true" : "false"}
                  >
                    <FolderOpen aria-hidden="true" />
                    {codeProject ? (
                      <>
                        <span className="code-workspace__workspace-name">{codeProject.name}</span>
                        <ChevronDown aria-hidden="true" />
                      </>
                    ) : null}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side="top"
                  align="start"
                  className="code-workspace__connect-menu"
                  onCloseAutoFocus={event => event.preventDefault()}
                >
                  <div className="code-workspace__connect-menu-heading">
                    <strong>Workspace</strong>
                    <span>Select the files and terminal workspace for this Code session.</span>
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
