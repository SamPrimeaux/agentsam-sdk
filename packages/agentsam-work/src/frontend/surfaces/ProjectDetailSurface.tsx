import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Clock3,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  GitBranch,
  Globe2,
  ListTodo,
  MessageSquarePlus,
  MoreHorizontal,
  Pin,
  Plus,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  WorkCalendarEvent,
  WorkCapabilities,
  WorkHost,
  WorkNavigate,
  WorkProject,
  WorkProjectChat,
  WorkProjectContextFile,
  WorkProjectInsights,
  WorkTicket,
  WorkTicketInput,
  WorkArtifact,
} from "../../contracts/index";
import type { WorkActions } from "../actions";
import { ProjectDeleteDialog, ProjectEditor, projectStatusLabel } from "../ProjectEditor";
import { Drawer, ErrorLine, Pill, formatDate, timeAgo } from "../shared";
import { TicketsSurface } from "./TicketsSurface";
import { ProjectChatsPanel } from "../ProjectChatsPanel";
import { ArtifactsSurface } from "./ArtifactsSurface";
import { ProjectWorkflowsPanel } from "./ProjectWorkflowsPanel";
import { ProjectTimelineCalendar } from "../ProjectTimelineCalendar";
import { statusTone } from "./ProjectsSurface";
import { EventEditor } from "../EventEditor";
import { isOpen, priorityRank, sameProject, STATUS_LABEL, STATUS_ORDER, STATUS_TONE } from "../ticket-plan";

type Tab = "home" | "tickets" | "timeline" | "files" | "workflows";
type ProjectPanel = "instructions" | "context" | "memory" | "scheduled" | "sessions";
type EventEditorState = { event: WorkCalendarEvent | null; draft?: { start: string; end: string; projectId?: string | null } };
type PreviewScheduledTask = {
  id: string;
  name: string;
  instructions: string;
  trigger: string;
  frequency: string;
  time: string;
  model: string;
  autonomy: string;
};

function formatContextFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function projectSessionDate(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.floor((today - day) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return days + " days ago";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function ProjectDetailSurface({
  project,
  projects = [],
  tickets = [],
  events = [],
  artifacts = [],
  capabilities,
  actions = {},
  onNavigate,
  onOpenTicket,
  onCreateTicket,
  chatHost,
  contextOwnerId = "",
  knowledgeAction,
  navigationToggle,
  mediaLibraryHref,
  composerControls,
}: {
  project: WorkProject;
  projects?: WorkProject[];
  tickets?: WorkTicket[];
  events?: WorkCalendarEvent[];
  artifacts?: WorkArtifact[];
  capabilities?: WorkCapabilities;
  actions?: WorkActions;
  onNavigate: WorkNavigate;
  onOpenTicket?: (ticket: WorkTicket) => void;
  onCreateTicket?: (defaults?: WorkTicketInput) => void;
  chatHost?: Pick<WorkHost, "listProjectChats" | "listAssignableChats" | "assignProjectChat" | "createProjectChat" | "projectInsights" | "projectTimer" | "projectApps" | "openArtifact" | "workflowProjects" | "stageProjectContextFiles" | "removeProjectContextFiles" | "downloadProjectContextFile">;
  contextOwnerId?: string;
  knowledgeAction?: ReactNode;
  navigationToggle?: ReactNode;
  mediaLibraryHref?: string;
  composerControls?: ReactNode;
}) {
  const [tab, setTab] = useState<Tab>(() => {
    if (typeof window === "undefined") return "home";
    const requested = new URLSearchParams(window.location.search).get("tab");
    return requested === "tickets" || requested === "timeline" || requested === "files" || requested === "workflows"
      ? requested
      : "home";
  });
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const projectMenuRef = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState(false);
  const [removalIntent, setRemovalIntent] = useState<"archive" | "delete" | null>(null);
  const [panel, setPanel] = useState<ProjectPanel | null>(null);
  const [eventEditor, setEventEditor] = useState<EventEditorState | null>(null);
  const [chatDraft, setChatDraft] = useState("");
  const [creatingChat, setCreatingChat] = useState(false);
  const [chatError, setChatError] = useState("");
  const [projectChats, setProjectChats] = useState<WorkProjectChat[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [insights, setInsights] = useState<WorkProjectInsights | null>(null);
  const [insightsError, setInsightsError] = useState("");
  const [timerBusy, setTimerBusy] = useState(false);
  const [timerMessage, setTimerMessage] = useState("");
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduledTasks, setScheduledTasks] = useState<PreviewScheduledTask[]>([]);
  const [toast, setToast] = useState("");
  const [instructionsDraft, setInstructionsDraft] = useState(project.objective ?? "");
  const [instructionsSaving, setInstructionsSaving] = useState(false);
  const [instructionsError, setInstructionsError] = useState("");
  const [contextComposerOpen, setContextComposerOpen] = useState(false);
  const [contextDraft, setContextDraft] = useState("");
  const [contextSaving, setContextSaving] = useState(false);
  const [contextError, setContextError] = useState("");
  const [contextFilesBusy, setContextFilesBusy] = useState(false);
  const [contextFilesError, setContextFilesError] = useState("");
  const contextFilesInputRef = useRef<HTMLInputElement>(null);

  const projectApps = chatHost?.projectApps?.(project) ?? [];
  const projectArtifacts = useMemo(
    () => artifacts.filter((artifact) => artifact.projectId === project.id && !artifact.deleted),
    [artifacts, project.id],
  );
  const projectTickets = useMemo(
    () => tickets.filter((ticket) => sameProject(ticket, project)),
    [tickets, project.id, project.name],
  );
  const projectEvents = useMemo(
    () => events.filter((event) => event.projectId === project.id),
    [events, project.id],
  );
  const upcoming = useMemo(
    () => projectEvents
      .filter((event) => Date.parse(event.end) >= Date.now() && event.status !== "cancelled")
      .sort((left, right) => Date.parse(left.start) - Date.parse(right.start))
      .slice(0, 8),
    [projectEvents],
  );
  const canEdit = capabilities?.projects.update ?? Boolean(actions.updateProject);
  const canCreateTicket = Boolean(actions.createTicket && onCreateTicket);
  const canDelete = capabilities?.projects.delete ?? Boolean(actions.deleteProject);
  const pinnedChats = useMemo(() => projectChats.filter((chat) => chat.starred), [projectChats]);
  const recentChats = useMemo(
    () => [...projectChats].sort((left, right) => right.updatedAt - left.updatedAt),
    [projectChats],
  );
  const nextTickets = useMemo(() => projectTickets
    .filter(isOpen)
    .sort((left, right) => {
      const statusOrder = STATUS_ORDER.indexOf(left.status) - STATUS_ORDER.indexOf(right.status);
      if (statusOrder) return statusOrder;
      const priorityOrder = priorityRank(left.priority) - priorityRank(right.priority);
      if (priorityOrder) return priorityOrder;
      const leftDue = left.dueAt ? Date.parse(left.dueAt) : Number.POSITIVE_INFINITY;
      const rightDue = right.dueAt ? Date.parse(right.dueAt) : Number.POSITIVE_INFINITY;
      if (leftDue !== rightDue) return leftDue - rightDue;
      return right.updatedAt - left.updatedAt;
    })
    .slice(0, 4), [projectTickets]);
  const completedTickets = useMemo(
    () => projectTickets.filter((ticket) => ticket.status === "shipped").length,
    [projectTickets],
  );
  const progressValue = Math.max(0, Math.min(100, Number.isFinite(project.progress) ? project.progress : 0));
  const totalTaskCount = project.totalTasks ?? projectTickets.length;

  useEffect(() => {
    setInstructionsDraft(project.objective ?? "");
    setInstructionsError("");
    setContextDraft(project.description ?? "");
    setContextError("");
    setContextFilesError("");
    setContextFilesBusy(false);
    setContextComposerOpen(false);
    setScheduledTasks([]);
  }, [project.id]);

  useEffect(() => {
    if (!projectMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!projectMenuRef.current?.contains(event.target as Node)) setProjectMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setProjectMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [projectMenuOpen]);

  useEffect(() => {
    if (!chatHost?.listProjectChats) {
      setProjectChats([]);
      return;
    }
    let cancelled = false;
    setChatsLoading(true);
    chatHost.listProjectChats(project.id)
      .then((next) => { if (!cancelled) setProjectChats(next); })
      .catch((cause) => { if (!cancelled) setChatError(cause instanceof Error ? cause.message : "Project sessions unavailable"); })
      .finally(() => { if (!cancelled) setChatsLoading(false); });
    return () => { cancelled = true; };
  }, [chatHost?.listProjectChats, project.id]);

  useEffect(() => {
    if (!chatHost?.projectInsights) {
      setInsights(null);
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const next = await chatHost.projectInsights!(project.id);
        if (!cancelled) { setInsights(next); setInsightsError(""); }
      } catch (cause) {
        if (!cancelled) setInsightsError(cause instanceof Error ? cause.message : "Project insights unavailable");
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { cancelled = true; window.removeEventListener("focus", refresh); };
  }, [chatHost?.projectInsights, project.id]);

  async function newProjectChat(initialMessage = "") {
    if (!chatHost?.createProjectChat || creatingChat) return;
    setCreatingChat(true);
    setChatError("");
    try {
      const message = initialMessage.trim();
      const chatId = await chatHost.createProjectChat(project.id, message || undefined, project.contextFiles ?? []);
      setChatDraft("");
      onNavigate("/chats/" + encodeURIComponent(chatId) + "?project=" + encodeURIComponent(project.id));
    } catch (cause) {
      setChatError(cause instanceof Error ? cause.message : "Could not create project session");
    } finally {
      setCreatingChat(false);
    }
  }

  async function changeTimer(action: "start" | "stop") {
    if (!chatHost?.projectTimer || timerBusy) return;
    const timerId = insights?.measurements?.activeTimer?.id;
    if (action === "stop" && !timerId) return;
    setTimerBusy(true);
    setTimerMessage("");
    try {
      const result = await chatHost.projectTimer(project.id, action, timerId);
      const latest = await chatHost.projectInsights?.(project.id);
      setInsights(latest ?? (previous => previous ? { ...previous, measurements: result.measurements } : previous));
      setTimerMessage(result.metricsPersisted
        ? action === "start" ? "Work timer running" : "Work session recorded"
        : "Work saved to time entries; the metrics snapshot still needs its database migration");
    } catch (cause) {
      setTimerMessage(cause instanceof Error ? cause.message : "Work timer unavailable");
    } finally {
      setTimerBusy(false);
    }
  }

  async function copyProjectLink() {
    const href = window.location.origin + "/projects/" + encodeURIComponent(project.id);
    try {
      await navigator.clipboard.writeText(href);
      setToast("Project link copied");
    } catch {
      setToast("Clipboard access is unavailable in this browser");
    }
    setProjectMenuOpen(false);
  }

  async function saveInstructions() {
    if (!actions.updateProject || instructionsSaving) return;
    setInstructionsSaving(true);
    setInstructionsError("");
    try {
      await actions.updateProject(project.id, { objective: instructionsDraft.trim() || null });
      setPanel(null);
      setToast("Instructions updated");
    } catch (cause) {
      setInstructionsError(cause instanceof Error ? cause.message : "Could not save project instructions");
    } finally {
      setInstructionsSaving(false);
    }
  }

  async function saveContext() {
    if (!actions.updateProject || contextSaving) return;
    setContextSaving(true);
    setContextError("");
    try {
      await actions.updateProject(project.id, { description: contextDraft.trim() });
      setContextComposerOpen(false);
      setPanel(null);
      setToast("Project notes saved");
    } catch (cause) {
      setContextError(cause instanceof Error ? cause.message : "Could not save project notes");
    } finally {
      setContextSaving(false);
    }
  }

  async function addContextFiles(files: File[]) {
    if (!files.length || contextFilesBusy) return;
    if (!actions.updateProject || !chatHost?.stageProjectContextFiles || !contextOwnerId) {
      setContextFilesError("Project file attachments are unavailable for this project.");
      return;
    }
    if ((project.contextFiles?.length ?? 0) + files.length > 20) {
      setContextFilesError("A project can include up to 20 context files.");
      return;
    }
    setContextFilesBusy(true);
    setContextFilesError("");
    let staged: WorkProjectContextFile[] = [];
    try {
      staged = await chatHost.stageProjectContextFiles(files, contextOwnerId);
      await actions.updateProject(project.id, {
        contextFiles: [...(project.contextFiles ?? []), ...staged],
      });
      setToast(staged.length === 1 ? "Context file added" : `${staged.length} context files added`);
    } catch (cause) {
      if (staged.length && chatHost.removeProjectContextFiles) {
        await chatHost.removeProjectContextFiles(staged, contextOwnerId).catch(() => undefined);
      }
      setContextFilesError(cause instanceof Error ? cause.message : "Could not add project context files");
    } finally {
      setContextFilesBusy(false);
    }
  }

  async function removeContextFile(file: WorkProjectContextFile) {
    if (!actions.updateProject || contextFilesBusy) return;
    setContextFilesBusy(true);
    setContextFilesError("");
    try {
      await actions.updateProject(project.id, {
        contextFiles: (project.contextFiles ?? []).filter((item) => item.id !== file.id),
      });
      // Keep the stored bytes: existing project conversations may still reference this attachment.
      setToast("Context file removed from project");
    } catch (cause) {
      setContextFilesError(cause instanceof Error ? cause.message : "Could not remove project context file");
    } finally {
      setContextFilesBusy(false);
    }
  }

  async function downloadContextFile(file: WorkProjectContextFile) {
    if (!chatHost?.downloadProjectContextFile || !contextOwnerId) {
      setContextFilesError("This project file is unavailable on this device.");
      return;
    }
    setContextFilesError("");
    try {
      await chatHost.downloadProjectContextFile(file, contextOwnerId);
    } catch (cause) {
      setContextFilesError(cause instanceof Error ? cause.message : "Could not download project context file");
    }
  }

  const openNewEvent = () => {
    const start = new Date();
    start.setMinutes(0, 0, 0);
    start.setHours(start.getHours() + 1);
    setPanel(null);
    setEventEditor({
      event: null,
      draft: { start: start.toISOString(), end: new Date(start.getTime() + 60 * 60_000).toISOString(), projectId: project.id },
    });
  };

  const editProject = () => {
    setProjectMenuOpen(false);
    setPanel(null);
    setEditing(true);
  };

  const archiveProject = async () => {
    await actions.deleteProject?.(project.id);
    onNavigate("/projects");
  };

  const deleteProject = async () => {
    await actions.deleteProject?.(project.id, { hard: true });
    onNavigate("/projects");
  };

  return (
    <div className="aw-page aw-project-detail" data-active-tab={tab} style={{ ["--aw-accent" as string]: project.accent }}>
      <header className="aw-project-topbar" ref={projectMenuRef}>
        <div className="aw-project-topbar__leading">
          <span className="aw-project-topbar__desktop-nav">{navigationToggle}</span>
          <button type="button" className="aw-project-topbar__projects" aria-label="Back to projects" onClick={() => onNavigate("/projects")}>Projects</button>
          <span className="aw-project-topbar__slash" aria-hidden="true">/</span>
          <div className="aw-project-topbar__menu">
            <button
              type="button"
              className="aw-project-topbar__project-trigger"
              aria-haspopup="menu"
              aria-expanded={projectMenuOpen}
              onClick={() => setProjectMenuOpen((open) => !open)}
            >
              <span>{project.name}</span>
              <ChevronDown size={14}/>
            </button>
            {projectMenuOpen ? (
              <div className="aw-project-topbar__popover" role="menu" aria-label="Project menu">
                {([
                  ["home", "Chats"],
                  ["tickets", "Tickets (" + projectTickets.length + ")"],
                  ["timeline", "Timeline"],
                  ["files", "Sources (" + projectArtifacts.length + ")"],
                  ["workflows", "Workflows"],
                ] as Array<[Tab, string]>).map(([nextTab, label]) => (
                  <button key={nextTab} type="button" role="menuitem" data-active={tab === nextTab} onClick={() => { setTab(nextTab); setProjectMenuOpen(false); }}>{label}</button>
                ))}
                <div className="aw-project-menu__divider"/>
                <button type="button" role="menuitem" onClick={() => { setPanel("instructions"); setProjectMenuOpen(false); }}>Instructions</button>
                <button type="button" role="menuitem" onClick={() => { setPanel("context"); setProjectMenuOpen(false); }}>Project context</button>
                <button type="button" role="menuitem" onClick={() => { setPanel("memory"); setProjectMenuOpen(false); }}>Memory</button>
                <button type="button" role="menuitem" onClick={() => { setPanel("scheduled"); setProjectMenuOpen(false); }}>Scheduled</button>
                <div className="aw-project-menu__divider"/>
                {canEdit ? <button type="button" role="menuitem" onClick={() => { void actions.updateProject?.(project.id, { starred: !project.starred }); setProjectMenuOpen(false); }}>{project.starred ? "Unpin project" : "Pin project"}</button> : null}
                <button type="button" role="menuitem" onClick={() => { window.open("/projects/" + encodeURIComponent(project.id), "_blank", "noopener,noreferrer"); setProjectMenuOpen(false); }}>Open in new tab <ExternalLink size={14}/></button>
                <button type="button" role="menuitem" onClick={() => void copyProjectLink()}>Copy link <Copy size={14}/></button>
                <div className="aw-project-menu__divider"/>
                {canEdit ? <button type="button" role="menuitem" onClick={editProject}>Edit details</button> : null}
                {canEdit && project.status !== "archived"
                  ? <button type="button" role="menuitem" onClick={() => { setProjectMenuOpen(false); setRemovalIntent("archive"); }}>Archive</button>
                  : null}
                {canDelete ? <button type="button" role="menuitem" data-danger onClick={() => { setProjectMenuOpen(false); setRemovalIntent("delete"); }}>Delete</button> : null}
              </div>
            ) : null}
          </div>
        </div>
        <div className="aw-project-topbar__actions">
          {knowledgeAction}
          {canEdit ? (
            <button
              type="button"
              className="aw-project-topbar__icon"
              aria-label={project.starred ? "Unpin project" : "Pin project"}
              aria-pressed={Boolean(project.starred)}
              onClick={() => { void actions.updateProject?.(project.id, { starred: !project.starred }); }}
            >
              <Pin size={17} fill={project.starred ? "currentColor" : "none"}/>
            </button>
          ) : null}
          <button type="button" className="aw-project-topbar__more" aria-label="More project options"
            aria-haspopup="menu" aria-expanded={projectMenuOpen} onClick={() => setProjectMenuOpen((open) => !open)}>
            <MoreHorizontal size={19}/>
          </button>
        </div>
      </header>

      <nav className="aw-project-mobile-tabs" role="tablist" aria-label="Project workspace">
        <button type="button" role="tab" aria-selected={tab === "home"} data-active={tab === "home"} onClick={() => setTab("home")}>Chats</button>
        <button type="button" role="tab" aria-selected={tab === "files"} data-active={tab === "files"} onClick={() => setTab("files")}>Sources</button>
      </nav>

      <div className="aw-project-workspace">
        <header className="aw-project-identity">
          {project.coverImageUrl
            ? <img className="aw-project-identity__image" src={project.coverImageUrl} alt="" />
            : <div className="aw-project-identity__fallback" aria-hidden>{project.initials || project.name.slice(0, 2).toUpperCase()}</div>}
          <div className="aw-project-identity__copy">
            <div className="aw-project-identity__eyebrow">
              <span>{project.projectType ? project.projectType.replace(/[-_]/g, " ") : "Project workspace"}</span>
              {project.updatedAt ? <><span aria-hidden="true">·</span><span>Updated {timeAgo(project.updatedAt)}</span></> : null}
            </div>
            <h1>{project.name}</h1>
            {project.description ? <p>{project.description}</p> : null}
            <div className="aw-project-identity__meta">
              <Pill tone={statusTone(project.status)}>{projectStatusLabel(project.status)}</Pill>
              {project.clientName ? <span>{project.clientName}</span> : null}
              {project.domain ? <span>{project.domain}</span> : null}
              {project.githubRepo ? <span className="aw-project-identity__repo"><GitBranch size={12}/>{project.branch || "Repository linked"}</span> : null}
            </div>
          </div>
          <div className="aw-project-identity__actions">
            {canCreateTicket ? <button type="button" className="aw-btn" onClick={() => onCreateTicket?.({ project: project.id })}><Plus size={14}/> New task</button> : null}
            {canEdit ? <button type="button" className="aw-btn aw-btn--primary" onClick={editProject}>Edit project</button> : null}
          </div>
        </header>

        <nav className="aw-project-work-tabs" role="tablist" aria-label="Project workspace">
          <button type="button" role="tab" aria-selected={tab === "home"} data-active={tab === "home"} onClick={() => setTab("home")}>Overview</button>
          <button type="button" role="tab" aria-selected={tab === "tickets"} data-active={tab === "tickets"} onClick={() => setTab("tickets")}>Tickets <span>{projectTickets.length}</span></button>
          <button type="button" role="tab" aria-selected={tab === "timeline"} data-active={tab === "timeline"} onClick={() => setTab("timeline")}>Timeline</button>
          <button type="button" role="tab" aria-selected={tab === "files"} data-active={tab === "files"} onClick={() => setTab("files")}>Files <span>{projectArtifacts.length}</span></button>
          <button type="button" role="tab" aria-selected={tab === "workflows"} data-active={tab === "workflows"} onClick={() => setTab("workflows")}>Workflows</button>
        </nav>

        {tab === "home" ? (
          <div className="aw-project-overview">
            <section className="aw-project-metrics" aria-label="Project overview">
              <article className="aw-project-metric">
                <span className="aw-project-metric__icon"><ListTodo size={16}/></span>
                <div><small>Open tasks</small><strong>{project.openTasks}</strong><span>{totalTaskCount ? `of ${totalTaskCount} tracked` : project.openTasks > 0 ? "Task records not loaded" : "No tickets yet"}</span></div>
              </article>
              <article className="aw-project-metric aw-project-metric--progress">
                <span className="aw-project-metric__icon"><Activity size={16}/></span>
                <div><small>Project progress</small><strong>{Math.round(progressValue)}%</strong><span className="aw-project-progress"><i style={{ width: `${progressValue}%` }}/></span></div>
              </article>
              <article className="aw-project-metric">
                <span className="aw-project-metric__icon"><FolderOpen size={16}/></span>
                <div><small>Linked files</small><strong>{projectArtifacts.length}</strong><span>Explicit project context</span></div>
              </article>
              <article className="aw-project-metric">
                <span className="aw-project-metric__icon"><MessageSquarePlus size={16}/></span>
                <div><small>Sessions</small><strong>{projectChats.length}</strong><span>{pinnedChats.length} pinned</span></div>
              </article>
            </section>

            <div className="aw-project-home-layout">
              <main className="aw-project-home-main">
                <section className="aw-project-section aw-project-start-section">
                  <header className="aw-project-section__header">
                    <div><span className="aw-project-section__eyebrow">PROJECT WORKSPACE</span><h2>Start working</h2><p>New sessions stay connected to this project.</p></div>
                    <span className="aw-project-scope"><span/> Project scoped</span>
                  </header>
                  {chatError ? <p role="alert" className="aw-error">{chatError}</p> : null}
                  <div className="aw-project-session-composer">
                  <form className="aw-project-composer" onSubmit={(event) => { event.preventDefault(); void newProjectChat(chatDraft); }}>
                    <div className="aw-project-composer__field">
                      <label htmlFor="aw-project-chat-prompt">New session in {project.name}</label>
                      <textarea
                        id="aw-project-chat-prompt"
                        className="aw-textarea"
                        rows={2}
                        value={chatDraft}
                        onChange={(event) => setChatDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            if (chatHost?.createProjectChat && chatDraft.trim() && !creatingChat) void newProjectChat(chatDraft);
                          }
                        }}
                        placeholder={"New session in " + project.name}
                        aria-label={"Start a new session in " + project.name}
                      />
                    </div>
                    <div className="aw-project-composer__controls">
                      <span>{chatHost?.createProjectChat ? "Project context is available in the session." : "Project chat is not available right now."}</span>
                      <div>
                        <button type="button" aria-label="Start a blank session" title="Start a blank session" disabled={!chatHost?.createProjectChat || creatingChat} onClick={() => void newProjectChat("")}><Plus size={17}/></button>
                        <button type="submit" aria-label="Start session" title="Start session" disabled={!chatHost?.createProjectChat || !chatDraft.trim() || creatingChat}>
                          <ArrowUpRight size={17}/>
                        </button>
                      </div>
                    </div>
                  </form>
                  <div className="aw-project-model-controls">{composerControls}</div>
                  </div>
                </section>

                <section className="aw-project-section aw-project-next-section">
                  <header className="aw-project-section__header">
                    <div><span className="aw-project-section__eyebrow">PRIORITIZED WORK</span><h2>Next up <span>{project.openTasks}</span></h2></div>
                    <div className="aw-project-section__actions">
                      <button type="button" className="aw-project-text-action" onClick={() => setTab("tickets")}>View all work <ArrowRight size={14}/></button>
                      {canCreateTicket ? <button type="button" className="aw-btn" onClick={() => onCreateTicket?.({ project: project.id })}><Plus size={14}/> New task</button> : null}
                    </div>
                  </header>
                  {nextTickets.length ? (
                    <div className="aw-project-work-list">
                      {nextTickets.map((ticket) => (
                        <button key={ticket.id} type="button" className="aw-project-work-item" onClick={() => onOpenTicket?.(ticket)} disabled={!onOpenTicket}>
                          <span className="aw-project-work-item__status" data-tone={STATUS_TONE[ticket.status]}><i/></span>
                          <span className="aw-project-work-item__copy"><strong>{ticket.title}</strong><small>{STATUS_LABEL[ticket.status]}{ticket.dueAt ? ` · Due ${formatDate(ticket.dueAt)}` : ""}</small></span>
                          {ticket.priority ? <span className="aw-project-work-item__priority">{ticket.priority}</span> : null}
                          <ArrowRight size={15}/>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="aw-project-empty-work">
                      <span>{project.openTasks > 0 ? <ListTodo size={19}/> : <CheckCircle2 size={19}/>}</span>
                      <div>
                        <strong>{project.openTasks > 0 ? `${project.openTasks} open tasks in this project` : completedTickets ? "You're clear on open work" : "No project tasks yet"}</strong>
                        <p>{project.openTasks > 0 ? "The project summary reports open work, but its task records are not available in this view yet." : completedTickets ? `${completedTickets} task${completedTickets === 1 ? "" : "s"} shipped. Add the next piece of work when you're ready.` : "Create a task to give this project a clear next step."}</p>
                      </div>
                      {project.openTasks > 0 ? <button type="button" className="aw-btn" onClick={() => setTab("tickets")}>Open tickets <ArrowRight size={13}/></button> : canCreateTicket ? <button type="button" className="aw-btn" onClick={() => onCreateTicket?.({ project: project.id })}><Plus size={14}/> Add task</button> : null}
                    </div>
                  )}
                </section>

                <section className="aw-project-section aw-project-recent-section">
                  <header className="aw-project-section__header">
                    <div><h2>Recents</h2></div>
                    {chatHost?.listProjectChats ? <button type="button" className="aw-project-text-action" onClick={() => setPanel("sessions")}>View all <ArrowRight size={14}/></button> : null}
                  </header>
                  <section className="aw-project-sessions" aria-label="Recent sessions">
                    {chatsLoading ? <p className="aw-project-sessions__empty">Loading project sessions…</p> : recentChats.length ? (
                      recentChats.slice(0, 8).map((chat) => (
                        <button key={chat.id} type="button" className="aw-project-session" onClick={() => onNavigate("/chats/" + encodeURIComponent(chat.id))}>
                          <span className="aw-project-session__marker">{chat.starred ? <Star size={13} fill="currentColor"/> : <MessageSquarePlus size={13}/>}</span>
                          <span className="aw-project-session__title">{chat.title}</span>
                          <span className="aw-project-session__date">{projectSessionDate(chat.updatedAt)}</span>
                          <ArrowUpRight size={14}/>
                        </button>
                      ))
                    ) : (
                      <div className="aw-project-sessions__empty-state"><MessageSquarePlus size={18}/><span><strong>No sessions yet</strong><small>Start a session above and it will appear here.</small></span></div>
                    )}
                  </section>
                </section>
              </main>

              <aside className="aw-project-sidebar" aria-label="Project details and resources">
                <section className="aw-project-sidebar-card aw-project-resources">
                  <button type="button" className="aw-project-resource-row" onClick={() => setPanel("instructions")}>
                    <span className="aw-project-resource-row__icon"><FileText size={16}/></span>
                    <span><strong>Instructions</strong><small>{project.objective ? "Project guidance" : "Add project guidance"}</small></span>
                    <small>{project.objective ? "View" : "Add"}</small>
                  </button>
                  <button type="button" className="aw-project-resource-row" onClick={() => setPanel("context")}>
                    <span className="aw-project-resource-row__icon"><FolderOpen size={16}/></span>
                    <span><strong>Context</strong><small>{projectArtifacts.length ? `${projectArtifacts.length} linked files` : project.description ? "Project notes and references" : "Files, links and notes"}</small></span>
                    <small>{projectArtifacts.length || project.description ? "View" : "Add"}</small>
                  </button>
                  <button type="button" className="aw-project-resource-row" onClick={() => setPanel("memory")}>
                    <span className="aw-project-resource-row__icon"><Brain size={16}/></span>
                    <span><strong>Memory</strong><small>{insights?.rules?.title || "Project-specific knowledge"}</small></span>
                    <small>View</small>
                  </button>
                  <button type="button" className="aw-project-resource-row" onClick={() => setPanel("scheduled")}>
                    <span className="aw-project-resource-row__icon"><Clock3 size={16}/></span>
                    <span><strong>Scheduled</strong><small>{upcoming.length ? `${upcoming.length} upcoming item${upcoming.length === 1 ? "" : "s"}` : "Scheduled tasks and reminders"}</small></span>
                    <small>{actions.createEvent ? "Add" : "View"}</small>
                  </button>
                </section>

                {projectArtifacts.length ? (
                  <section className="aw-project-sidebar-card aw-project-linked-files">
                    <header><h2>Linked files</h2><button type="button" onClick={() => setPanel("context")}>View all</button></header>
                    {projectArtifacts.slice(0, 4).map((artifact) => (
                      <button key={artifact.id} type="button" className="aw-project-linked-file" onClick={() => void chatHost?.openArtifact?.(artifact)} disabled={!chatHost?.openArtifact}>
                        <span>{artifact.kind === "image" && artifact.preview ? <img src={artifact.preview} alt=""/> : <FolderOpen size={15}/>}</span>
                        <span><strong>{artifact.name}</strong><small>{artifact.sourceLabel || artifact.kind}</small></span>
                        <ArrowUpRight size={13}/>
                      </button>
                    ))}
                  </section>
                ) : null}

                {(project.githubRepo || project.domain || project.launchDate || project.projectType || (project.tags?.length ?? 0) > 0) ? (
                  <section className="aw-project-sidebar-card aw-project-details-card">
                    <header><h2>Project details</h2>{canEdit ? <button type="button" onClick={editProject}>Edit</button> : null}</header>
                    {project.githubRepo ? <div className="aw-project-detail-field"><GitBranch size={14}/><span><small>Repository</small><strong>{project.githubRepo}</strong>{project.branch ? <small>Branch · {project.branch}</small> : null}</span></div> : null}
                    {project.domain ? <div className="aw-project-detail-field"><Globe2 size={14}/><span><small>Domain</small><strong>{project.domain}</strong></span></div> : null}
                    {project.launchDate ? <div className="aw-project-detail-field"><CalendarClock size={14}/><span><small>Target launch</small><strong>{formatDate(project.launchDate)}</strong></span></div> : null}
                    {project.projectType ? <div className="aw-project-detail-tags"><span>{project.projectType.replace(/[-_]/g, " ")}</span>{(project.tags ?? []).map((tag) => <span key={tag}>{tag}</span>)}</div> : null}
                  </section>
                ) : null}

                {insights?.measurements ? (
                  <section className="aw-project-sidebar-card aw-project-time-card">
                    <header><h2>Time tracked</h2><Clock3 size={15}/></header>
                    <div className="aw-project-time-card__value">{insights.measurements.measured.available ? insights.measurements.measured.hours.toFixed(1) : "—"}<small>hours</small></div>
                    <p>{insights.measurements.activeTimer ? `Running · ${insights.measurements.activeTimer.label}` : insights.measurements.measured.available ? `${insights.measurements.measured.entries} recorded sessions` : "No measured work sessions yet"}</p>
                    {insights.costs ? <p>{new Intl.NumberFormat(undefined, { style: "currency", currency: insights.costs.currency || "USD" }).format(insights.costs.recordedTotal)} recorded cost</p> : null}
                    {chatHost?.projectTimer ? <button type="button" className="aw-btn" disabled={timerBusy} onClick={() => void changeTimer(insights.measurements?.activeTimer ? "stop" : "start")}><Clock3 size={14}/>{insights.measurements.activeTimer ? "Stop & record" : "Start timer"}</button> : null}
                    {timerMessage ? <p role="status" className="aw-project-time-card__message">{timerMessage}</p> : null}
                  </section>
                ) : null}

                {projectApps.length ? (
                  <section className="aw-project-sidebar-card aw-project-tools-card">
                    <header><h2>Project tools</h2></header>
                    {projectApps.map((app) => <button key={app.id} type="button" onClick={() => onNavigate(app.href)}><span><strong>{app.label}</strong><small>{app.description}</small></span><ArrowUpRight size={14}/></button>)}
                  </section>
                ) : null}
              </aside>
            </div>
          </div>
        ) : null}

        {tab === "tickets" ? (
          <section className="aw-project-full-view" aria-label="Project tickets">
            <header className="aw-project-full-view__header">
              <div><h2>Tickets</h2><p>{projectTickets.length} work items in this project</p></div>
              {actions.createTicket ? <button type="button" className="aw-btn aw-btn--primary" onClick={() => onCreateTicket?.({ project: project.id })}><Plus size={14}/> New ticket</button> : null}
            </header>
            <TicketsSurface
              embedded
              tickets={tickets}
              projects={projects}
              projectId={project.id}
              capabilities={capabilities?.tickets}
              onCreate={actions.createTicket}
              onUpdate={actions.updateTicket}
              onDelete={actions.deleteTicket}
              onSchedule={actions.scheduleTicket}
              onOpenTicket={onOpenTicket}
              onCreateTicket={() => onCreateTicket?.({ project: project.id })}
              hideTimelineMode
            />
          </section>
        ) : null}

        {tab === "files" ? (
          <ArtifactsSurface
            artifacts={projectArtifacts}
            onOpenArtifact={chatHost?.openArtifact}
            title={project.name + " · Files"}
            showCreateSection={false}
            emptyMessage="Add files and references that AgentSam should use while working on this project."
          />
        ) : null}

        {tab === "workflows" ? (
          <ProjectWorkflowsPanel project={project} host={chatHost?.workflowProjects} />
        ) : null}

        {tab === "timeline" ? (
          <section className="aw-project-full-view" aria-label="Project timeline">
            <header className="aw-project-full-view__header">
              <div><h2>Timeline</h2><p>Plan and adjust project work on the calendar.</p></div>
            </header>
            <ProjectTimelineCalendar
              project={project}
              tickets={projectTickets}
              events={projectEvents}
              projects={projects}
              actions={actions}
              onOpenTicket={onOpenTicket}
              onCreateTicket={onCreateTicket}
            />
          </section>
        ) : null}
      </div>

      {panel === "instructions" ? (
        <Drawer
          title="Instructions"
          onClose={() => setPanel(null)}
          footer={canEdit ? (
            <>
              <button type="button" className="aw-btn" onClick={() => setPanel(null)}>Cancel</button>
              <button type="button" className="aw-btn aw-btn--primary" disabled={instructionsSaving} onClick={() => void saveInstructions()}>{instructionsSaving ? "Saving…" : "Save instructions"}</button>
            </>
          ) : undefined}
        >
          <div className="aw-project-panel-content">
            <p>Give AgentSam durable guidance for work inside this project.</p>
            <label className="aw-project-panel-field">
              <span>Project instructions</span>
              <textarea rows={9} value={instructionsDraft} onChange={(event) => setInstructionsDraft(event.target.value)} placeholder="Describe the goals, constraints, preferred approach and important decisions for this project…" disabled={!canEdit}/>
            </label>
            {instructionsError ? <p role="alert" className="aw-error">{instructionsError}</p> : null}
            <small className="aw-project-panel-hint">These instructions are stored with the project objective.</small>
          </div>
        </Drawer>
      ) : null}

      {panel === "context" ? (
        <Drawer
          title="Context"
          onClose={() => { setPanel(null); setContextComposerOpen(false); setContextDraft(""); setContextError(""); setContextFilesError(""); }}
          footer={contextComposerOpen ? (
            <>
              <button type="button" className="aw-btn" disabled={contextSaving} onClick={() => { setContextComposerOpen(false); setContextError(""); }}>Cancel</button>
              <button type="button" className="aw-btn aw-btn--primary" disabled={contextSaving || !canEdit} onClick={() => void saveContext()}>{contextSaving ? "Saving…" : "Save notes"}</button>
            </>
          ) : canEdit ? (
            <div className="aw-project-context-actions">
              <button type="button" className="aw-btn aw-btn--primary" disabled={contextFilesBusy} onClick={() => contextFilesInputRef.current?.click()}><Plus size={14}/> Add context</button>
              <button type="button" className="aw-btn" onClick={() => { setContextDraft(project.description ?? ""); setContextError(""); setContextComposerOpen(true); }}>Add notes</button>
            </div>
          ) : undefined}
        >
          <div className="aw-project-panel-content">
            <p>Keep the files, links and notes that AgentSam should be able to refer to while working on this project.</p>
            <input
              ref={contextFilesInputRef}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                void addContextFiles(files);
              }}
              aria-label="Choose project context files"
            />
            {contextComposerOpen ? (
              <div className="aw-project-context-composer">
                <label className="aw-project-panel-field">
                  <span>Project notes and references</span>
                  <textarea rows={5} value={contextDraft} onChange={(event) => setContextDraft(event.target.value)} placeholder="Add background, reference links, or other useful project context…"/>
                </label>
                {contextError ? <p role="alert" className="aw-error">{contextError}</p> : null}
              </div>
            ) : project.description ? (
              <section className="aw-project-local-context">
                <strong>Project notes</strong>
                <p>{project.description}</p>
              </section>
            ) : null}
            {contextFilesError ? <p role="alert" className="aw-error">{contextFilesError}</p> : null}
            {project.contextFiles?.length ? (
              <section className="aw-project-context-attachments">
                <strong>Attached files</strong>
                <div className="aw-project-context-attachment-list">
                  {project.contextFiles.map((file) => (
                    <div className="aw-project-context-attachment" key={file.id}>
                      <FileText size={16} aria-hidden="true"/>
                      <span className="aw-project-context-attachment__name" title={file.name}>
                        <strong>{file.name}</strong>
                        <small>{formatContextFileSize(file.size)}</small>
                      </span>
                      <button type="button" className="aw-icon-btn" aria-label={`Download ${file.name}`} title="Download" onClick={() => void downloadContextFile(file)}><Download size={14}/></button>
                      {canEdit ? <button type="button" className="aw-icon-btn" aria-label={`Remove ${file.name}`} title="Remove from project" disabled={contextFilesBusy} onClick={() => void removeContextFile(file)}><Trash2 size={14}/></button> : null}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
            {projectArtifacts.length ? (
              <div className="aw-project-context-files">
                {projectArtifacts.map((artifact) => (
                  <button key={artifact.id} type="button" onClick={() => void chatHost?.openArtifact?.(artifact)}>
                    <span>{artifact.kind === "image" && artifact.preview ? <img src={artifact.preview} alt=""/> : <FolderOpen size={16}/>}</span>
                    <strong>{artifact.name}</strong>
                    <ArrowUpRight size={14}/>
                  </button>
                ))}
              </div>
            ) : null}
            {!projectArtifacts.length && !project.contextFiles?.length ? (
              <p className="aw-project-panel-content__empty">No files are explicitly linked to this project yet.</p>
            ) : null}
            {project.githubRepo ? <section><strong>Repository</strong><p>{project.githubRepo}{project.branch ? " · " + project.branch : ""}</p></section> : null}
            {project.domain ? <section><strong>Domain</strong><p>{project.domain}</p></section> : null}
            {projectApps.length ? (
              <section className="aw-project-panel-apps">
                <strong>Project tools</strong>
                {projectApps.map((app) => <button key={app.id} type="button" className="aw-btn" onClick={() => onNavigate(app.href)}>{app.label}<ArrowUpRight size={13}/></button>)}
              </section>
            ) : null}
            {knowledgeAction ? <section><strong>Project knowledge</strong>{knowledgeAction}</section> : null}
            {mediaLibraryHref ? <a className="aw-project-panel-link" href={mediaLibraryHref} target="_blank" rel="noreferrer">Open Media Library</a> : null}
          </div>
        </Drawer>
      ) : null}

      {panel === "memory" ? (
        <Drawer title="Memory" onClose={() => setPanel(null)}>
          <div className="aw-project-panel-content">
            {insightsError ? <p role="alert" className="aw-error">{insightsError}</p> : null}
            {insights?.rules ? (
              <section>
                <strong>{insights.rules.title}</strong>
                <p>Active project rules · version {insights.rules.version}</p>
                <small>Updated {formatDate(insights.rules.updatedAt)}</small>
              </section>
            ) : <p className="aw-project-panel-content__empty">No active account-owned project rules are available for this project.</p>}
            {insights?.measurements ? (
              <section>
                <strong>Project activity</strong>
                <p>{insights.measurements.measured.available ? insights.measurements.measured.hours.toFixed(2) + " measured hours" : "No measured work sessions"}</p>
                {insights.costs ? <p>{new Intl.NumberFormat(undefined, { style: "currency", currency: insights.costs.currency || "USD" }).format(insights.costs.recordedTotal)} recorded cost</p> : null}
                {chatHost?.projectTimer ? (
                  <button type="button" className="aw-btn" disabled={timerBusy} onClick={() => void changeTimer(insights.measurements?.activeTimer ? "stop" : "start")}>
                    {insights.measurements.activeTimer ? "Stop & record work" : "Start project work"}
                  </button>
                ) : null}
                {timerMessage ? <p role="status">{timerMessage}</p> : null}
              </section>
            ) : null}
          </div>
        </Drawer>
      ) : null}

      {panel === "scheduled" ? (
        <Drawer
          title="Scheduled"
          onClose={() => setPanel(null)}
          footer={
            <>
              <button type="button" className="aw-btn aw-btn--primary" onClick={() => { setPanel(null); setScheduleOpen(true); }}><Plus size={14}/> New scheduled task</button>
              {actions.createEvent ? <button type="button" className="aw-btn" onClick={openNewEvent}>Add calendar event</button> : null}
            </>
          }
        >
          <div className="aw-project-panel-content">
            {scheduledTasks.length ? (
              <section className="aw-project-scheduled-list">
                <strong>Assistant tasks</strong>
                {scheduledTasks.map((task) => (
                  <article key={task.id} className="aw-project-scheduled-task">
                    <span><strong>{task.name}</strong><small>{task.frequency} · {task.time} · {task.model}</small></span>
                    <span className="aw-project-scheduled-task__status">Draft</span>
                  </article>
                ))}
              </section>
            ) : null}
            {upcoming.length ? (
              <section className="aw-project-scheduled-list">
                <strong>Calendar events</strong>
                {upcoming.map((event) => (
                  <button key={event.id} type="button" className="aw-project-scheduled-item" onClick={() => { setPanel(null); setEventEditor({ event }); }}>
                    <span><strong>{event.title}</strong><small>{formatDate(event.start)} · {new Date(event.start).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</small></span>
                    <ArrowUpRight size={14}/>
                  </button>
                ))}
              </section>
            ) : null}
            {!scheduledTasks.length && !upcoming.length ? <p className="aw-project-panel-content__empty">Nothing scheduled for this project yet.</p> : null}
          </div>
        </Drawer>
      ) : null}

      {panel === "sessions" ? (
        <Drawer title="Project sessions" onClose={() => setPanel(null)}>
          {chatHost ? <ProjectChatsPanel projectId={project.id} host={chatHost} onNavigate={onNavigate}/> : <p>No project chat connection is available.</p>}
        </Drawer>
      ) : null}

      {scheduleOpen ? (
        <ScheduledTaskDialog
          projectName={project.name}
          onClose={() => setScheduleOpen(false)}
          onSave={(task) => {
            setScheduledTasks((items) => [task, ...items]);
            setScheduleOpen(false);
            setToast("Schedule added");
          }}
        />
      ) : null}

      {toast ? <div className="aw-project-toast" role="status"><span>{toast}</span><button type="button" aria-label="Dismiss notification" onClick={() => setToast("")}><X size={13}/></button></div> : null}

      {eventEditor ? (
        <EventEditor
          event={eventEditor.event}
          draft={eventEditor.draft}
          projects={projects}
          canSave={Boolean(eventEditor.event ? actions.updateEvent && !eventEditor.event.readOnly : actions.createEvent)}
          canDelete={Boolean(actions.deleteEvent && !eventEditor.event?.readOnly)}
          onClose={() => setEventEditor(null)}
          onSave={async (input) => {
            if (eventEditor.event) await actions.updateEvent?.(eventEditor.event.id, input);
            else await actions.createEvent?.(input);
          }}
          onDelete={eventEditor.event && actions.deleteEvent && !eventEditor.event.readOnly ? async () => { await actions.deleteEvent?.(eventEditor.event!.id); } : undefined}
        />
      ) : null}

      {editing ? (
        <ProjectEditor
          project={project}
          coverImages={artifacts}
          mediaLibraryHref={mediaLibraryHref}
          onRefreshAssets={actions.refresh}
          onClose={() => setEditing(false)}
          onSave={async (input) => { await actions.updateProject?.(project.id, input); }}
        />
      ) : null}

      {removalIntent ? (
        <ProjectDeleteDialog
          project={project}
          intent={removalIntent}
          onClose={() => setRemovalIntent(null)}
          onArchive={removalIntent === "archive" && actions.deleteProject ? archiveProject : undefined}
          onDelete={removalIntent === "delete" && actions.deleteProject ? deleteProject : undefined}
        />
      ) : null}
    </div>
  );
}


function ScheduledTaskDialog({
  projectName,
  onClose,
  onSave,
}: {
  projectName: string;
  onClose: () => void;
  onSave: (task: PreviewScheduledTask) => void;
}) {
  const [name, setName] = useState("Daily project briefing");
  const [instructions, setInstructions] = useState("Review recent project activity, summarize what changed and identify the next useful actions.");
  const [autonomy, setAutonomy] = useState("Auto");
  const model = "Assigned agent's default";
  const [trigger, setTrigger] = useState("Schedule");
  const [frequency, setFrequency] = useState("Daily");
  const [time, setTime] = useState("12:38");
  const [advanced, setAdvanced] = useState(false);
  const [requireApproval, setRequireApproval] = useState(true);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="aw-schedule-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="aw-schedule-dialog" role="dialog" aria-modal="true" aria-labelledby="aw-schedule-title">
        <header className="aw-schedule-dialog__head">
          <h2 id="aw-schedule-title">New scheduled task</h2>
          <button type="button" className="aw-icon-btn" aria-label="Close" onClick={onClose}><X size={17}/></button>
        </header>
        <div className="aw-schedule-dialog__body">
          <label className="aw-schedule-field">
            <span>Name</span>
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Give this task a name"/>
          </label>
          <label className="aw-schedule-field">
            <span>Instructions</span>
            <textarea rows={4} value={instructions} onChange={(event) => setInstructions(event.target.value)} placeholder={"What should AgentSam do for " + projectName + "?"}/>
          </label>
          <div className="aw-schedule-model-row">
            <label className="aw-schedule-field">
              <span>Execution</span>
              <select value={autonomy} onChange={(event) => setAutonomy(event.target.value)}>
                <option>Auto</option>
                <option>Ask before actions</option>
                <option>Review first</option>
              </select>
            </label>
            <label className="aw-schedule-field">
              <span>Model</span>
              <input value={model} readOnly aria-label="Model"/>
            </label>
          </div>
          <div className="aw-schedule-info">
            <span className="aw-schedule-info__icon">i</span>
            <p>This task will use the project context. Approval-required actions can pause for your review.</p>
          </div>
          <div className="aw-schedule-trigger">
            <span>Trigger</span>
            <label><select value={trigger} onChange={(event) => setTrigger(event.target.value)}><option>Schedule</option><option>Project event</option><option>Manual</option></select></label>
            {trigger === "Schedule" ? (
              <>
                <label><select value={frequency} onChange={(event) => setFrequency(event.target.value)}><option>Daily</option><option>Weekdays</option><option>Weekly</option><option>Monthly</option></select></label>
                <label className="aw-schedule-time"><input type="time" value={time} onChange={(event) => setTime(event.target.value)}/></label>
              </>
            ) : null}
          </div>
          <button type="button" className="aw-schedule-advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced((open) => !open)}>
            <span>Advanced settings</span><ChevronDown size={15}/>
          </button>
          {advanced ? (
            <div className="aw-schedule-advanced">
              <label><input type="checkbox" checked={requireApproval} onChange={(event) => setRequireApproval(event.target.checked)}/> Require approval before external actions</label>
              <p>Execution limits, notifications and retry behavior are controlled by the Local Studio host.</p>
            </div>
          ) : null}
        </div>
        <footer className="aw-schedule-dialog__foot">
          <button type="button" className="aw-btn" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="aw-btn aw-btn--primary"
            disabled={!name.trim() || !instructions.trim()}
            onClick={() => onSave({
              id: "preview_schedule_" + Date.now(),
              name: name.trim(),
              instructions: instructions.trim(),
              trigger,
              frequency,
              time,
              model,
              autonomy: requireApproval ? autonomy + " · approval required" : autonomy,
            })}
          >Create</button>
        </footer>
      </section>
    </div>
  );
}
