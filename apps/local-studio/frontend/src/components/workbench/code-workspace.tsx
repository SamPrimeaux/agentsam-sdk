import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, Cloud, FolderOpen, Plus, Search, Settings2, SquarePen } from "lucide-react";
import { IconAction } from "@/components/ui/icon-action";
import { Composer } from "@/components/workbench/composer";
import { CodeBranchPicker } from "./code-branch-picker";
import { CodeMachinePicker } from "./code-machine-picker";
import { CodeCloudRepos } from "./code-cloud-repos";
import { MessageList } from "@/components/workbench/thread";
import { WorkspaceGate } from "@/components/workbench/workspace-gate";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
  const cloudRepo = useWorkStore(state => state.codeCloudRepo);
  const setActiveCodeProject = useWorkStore(state => state.setActiveCodeProject);
  const sideTabs = useWorkStore(state => state.sideTabs);
  const sideOpen = useWorkStore(state => state.sideOpen);
  const openSideTab = useWorkStore(state => state.openSideTab);
  const setActiveSideTab = useWorkStore(state => state.setActiveSideTab);
  const setSideOpen = useWorkStore(state => state.setSideOpen);
  const sideComposerVisible = useWorkStore(state => state.sideComposerVisible);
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
  const [pairingNonce, setPairingNonce] = useState(0);
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [workspaceSearch, setWorkspaceSearch] = useState("");
  const workspaceSearchRef = useRef<HTMLInputElement>(null);
  const normalizedWorkspaceSearch = workspaceSearch.trim().toLowerCase();
  const matchesWorkspace = (project: typeof projectOptions[number]) => !normalizedWorkspaceSearch
    || [project.name, project.workspaceRoot, project.cwd].some(value => value?.toLowerCase().includes(normalizedWorkspaceSearch));
  const visibleFilesystemProjects = filesystemProjects.filter(matchesWorkspace);
  const visibleScratchProjects = scratchProjects.filter(matchesWorkspace);

  useEffect(() => {
    if (!active || !hydrated || activeCodeSessionId) return;
    createCodeSession();
  }, [active, hydrated, activeCodeSessionId, createCodeSession]);

  function chooseProject(id: string | null) {
    setActiveCodeProject(id);
    setConnectOpen(false);
    setConnectDialogOpen(false);
    // Switching a project must not take a live terminal or other side tool away.
    if (id && !sideOpen) {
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
      data-side-composer-visible={sideComposerVisible ? "true" : "false"}
      aria-label="Code workspace"
    >
      <header className="code-workspace__header" aria-label="Code conversation navigation">
        <div className="code-workspace__header-leading">
          <IconAction variant="ghost" size="icon-sm" label="Previous code session" hint="Previous code session" disabled={!previousCodeSessionId}
            onClick={() => previousCodeSessionId && setActiveCodeSession(previousCodeSessionId)}>
            <ArrowLeft size={17} aria-hidden="true" />
          </IconAction>
          <IconAction variant="ghost" size="icon-sm" label="Next code session" hint="Next code session" disabled={!nextCodeSessionId}
            onClick={() => nextCodeSessionId && setActiveCodeSession(nextCodeSessionId)}>
            <ArrowRight size={17} aria-hidden="true" />
          </IconAction>
          <IconAction variant="ghost" size="icon-sm" label="New code session" hint="New code session" onClick={() => createCodeSession()}>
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
              <h1>What should we build?</h1>
              <p>Code · Build · Integrate · Automate · Deploy</p>
            </div>
          )}

          <div className="code-workspace__start-composer">
            <div className="code-workspace__context-row" role="group" aria-label="Code environment">
              <Popover
                open={connectOpen}
                onOpenChange={open => {
                  setConnectOpen(open);
                  if (open) setWorkspaceSearch("");
                }}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="code-workspace__context-chip"
                    aria-label={cloudRepo ? `Environment: ${cloudRepo.fullName}` : codeProject ? `Environment: ${codeProject.name}` : "Choose environment"}
                    title={cloudRepo?.fullName ?? codeProject?.name ?? "Choose environment"}
                    data-has-project={cloudRepo || codeProject ? "true" : "false"}
                  >
                    {cloudRepo ? <Cloud aria-hidden="true" /> : <FolderOpen aria-hidden="true" />}
                    <span className="code-workspace__workspace-name">{cloudRepo?.fullName ?? codeProject?.name ?? "Choose environment"}</span>
                    <ChevronDown aria-hidden="true" />
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  side="top"
                  align="start"
                  className="code-workspace__connect-menu"
                  onOpenAutoFocus={event => {
                    event.preventDefault();
                    workspaceSearchRef.current?.focus();
                  }}
                >
                  <label className="agentsam-picker-search code-workspace__picker-search">
                    <Search size={15} aria-hidden="true" />
                    <input
                      ref={workspaceSearchRef}
                      aria-label="Search environments"
                      value={workspaceSearch}
                      onChange={event => setWorkspaceSearch(event.target.value)}
                      placeholder="Find a project or repository…"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>

                  <div className="code-workspace__environment-list">
                    <CodeCloudRepos search={normalizedWorkspaceSearch} onPicked={() => setConnectOpen(false)} />
                    <div className="code-workspace__menu-separator" />
                    <div className="code-workspace__environment-section">Local workspaces</div>
                    {visibleFilesystemProjects.length ? visibleFilesystemProjects.map(project => (
                      <button
                        type="button"
                        key={project.id}
                        className="code-workspace__environment-row"
                        aria-pressed={activeCodeProjectId === project.id}
                        onClick={() => chooseProject(project.id)}
                        title={project.workspaceRoot || project.cwd}
                      >
                        <FolderOpen aria-hidden="true" />
                        <span className="code-workspace__environment-copy">
                          <span>{project.name}</span>
                          <small>{project.workspaceRoot || project.cwd || "Local workspace"}</small>
                        </span>
                        {activeCodeProjectId === project.id ? <Check className="code-workspace__selected-mark" aria-hidden="true" /> : null}
                      </button>
                    )) : (
                      <p className="code-workspace__environment-empty">
                        {normalizedWorkspaceSearch ? "No matching local workspaces." : "No local workspace has been connected yet."}
                      </p>
                    )}

                    {visibleScratchProjects.length ? (
                      <>
                        <div className="code-workspace__menu-separator" />
                        <div className="code-workspace__environment-section">Projects</div>
                        {visibleScratchProjects.map(project => (
                          <button
                            type="button"
                            key={project.id}
                            className="code-workspace__environment-row"
                            aria-pressed={activeCodeProjectId === project.id}
                            onClick={() => chooseProject(project.id)}
                          >
                            <FolderOpen aria-hidden="true" />
                            <span className="code-workspace__environment-copy">
                              <span>{project.name}</span>
                              <small>Browser-based project</small>
                            </span>
                            {activeCodeProjectId === project.id ? <Check className="code-workspace__selected-mark" aria-hidden="true" /> : null}
                          </button>
                        ))}
                      </>
                    ) : null}

                    {!normalizedWorkspaceSearch || "work without a folder".includes(normalizedWorkspaceSearch) ? (
                      <>
                        <div className="code-workspace__menu-separator" />
                        <button type="button" className="code-workspace__environment-row" aria-pressed={!activeCodeProjectId && !cloudRepo} onClick={() => chooseProject(null)}>
                          <FolderOpen aria-hidden="true" />
                          <span className="code-workspace__environment-copy">
                            <span>Work without a folder</span>
                            <small>Start with a new task and choose a workspace later</small>
                          </span>
                          {!activeCodeProjectId && !cloudRepo ? <Check className="code-workspace__selected-mark" aria-hidden="true" /> : null}
                        </button>
                      </>
                    ) : null}
                  </div>

                  <div className="code-workspace__menu-separator" />
                  <button type="button" className="code-workspace__connect-workspace" onClick={() => { setConnectOpen(false); setConnectDialogOpen(true); }}>
                    <Plus size={15} aria-hidden="true" />
                    Connect a local workspace
                  </button>
                  <button type="button" className="code-workspace__connect-workspace" onClick={() => {
                    setConnectOpen(false);
                    window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/settings/agents?view=cloud" } }));
                  }}>
                    <Settings2 size={15} aria-hidden="true" />
                    Cloud settings
                  </button>
                </PopoverContent>
              </Popover>

              {cloudRepo ? (
                <span className="code-workspace__runtime-chip"><Cloud aria-hidden="true" />Cloud · {cloudRepo.defaultBranch}</span>
              ) : codeProject?.kind === "filesystem" ? (
                <>
                  <CodeMachinePicker onPaired={() => setPairingNonce(nonce => nonce + 1)} />
                  <CodeBranchPicker key={codeProject.id + ":" + pairingNonce} project={codeProject} />
                </>
              ) : codeProject ? (
                <span className="code-workspace__runtime-chip">Scratch project</span>
              ) : null}
            </div>

            <WorkspaceGate
              project={null}
              force
              application="code"
              presentation="dialog"
              open={connectDialogOpen}
              onOpenChange={setConnectDialogOpen}
              onProjectSelect={id => chooseProject(id)}
            />

            {!sideComposerVisible && (codeChat ? (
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
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
