import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock3,
  FileText,
  FolderOpen,
  GitBranch,
  Globe2,
  ListTodo,
  MessageSquarePlus,
  Plus,
  Star,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  WorkCalendarEvent,
  WorkCapabilities,
  WorkHost,
  WorkNavigate,
  WorkProject,
  WorkProjectChat,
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
  knowledgeAction,
  navigationToggle,
  mediaLibraryHref,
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
  chatHost?: Pick<WorkHost, "listProjectChats" | "listAssignableChats" | "assignProjectChat" | "createProjectChat" | "projectInsights" | "projectTimer" | "projectApps" | "openArtifact" | "workflowProjects">;
  knowledgeAction?: ReactNode;
  navigationToggle?: ReactNode;
  mediaLibraryHref?: string;
}) {
  const [tab, setTab] = useState<Tab>("home");
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const projectMenuRef = useRef<HTMLDivElement>(null);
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
    () => projectChats.filter((chat) => !chat.starred).sort((left, right) => right.updatedAt - left.updatedAt),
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
      const chatId = await chatHost.createProjectChat(project.id, message || undefined);
      setChatDraft("");
      onNavigate("/chats/" + encodeURIComponent(chatId));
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
      <header className="aw-project-topbar">
        <div className="aw-project-topbar__leading">
          {navigationToggle}
          <button type="button" className="aw-project-topbar__projects" onClick={() => onNavigate("/projects")}>Projects</button>
          <span className="aw-project-topbar__slash" aria-hidden="true">/</span>
          <div className="aw-project-topbar__menu" ref={projectMenuRef}>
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
              <div className="aw-project-topbar__popover" role="menu" aria-label="Project actions">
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
              <Star size={17} fill={project.starred ? "currentColor" : "none"}/>
            </button>
          ) : null}
        </div>
      </header>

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
                  <form className="aw-project-composer" onSubmit={(event) => { event.preventDefault(); void newProjectChat(chatDraft); }}>
                    <div className="aw-project-composer__field">
                      <label htmlFor="aw-project-chat-prompt">What would you like to work on?</label>
                      <textarea
                        id="aw-project-chat-prompt"
                        className="aw-textarea"
                        rows={3}
                        value={chatDraft}
                        onChange={(event) => setChatDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            if (chatHost?.createProjectChat && chatDraft.trim() && !creatingChat) void newProjectChat(chatDraft);
                          }
                        }}
                        placeholder="Describe the next thing you want to build, solve, or organize…"
                        aria-label={"Start a new session in " + project.name}
                      />
                    </div>
                    <div className="aw-project-composer__controls">
                      <span>{chatHost?.createProjectChat ? "Project context is available in the session." : "Session launch is unavailable in this preview."}</span>
                      <div>
                        <button type="button" aria-label="Start a blank session" title="Start a blank session" disabled={!chatHost?.createProjectChat || creatingChat} onClick={() => void newProjectChat("")}><Plus size={17}/></button>
                        <button type="submit" aria-label="Start session" title="Start session" disabled={!chatHost?.createProjectChat || !chatDraft.trim() || creatingChat}>
                          <ArrowUpRight size={17}/>
                        </button>
                      </div>
                    </div>
                  </form>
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
                    <div><span className="aw-project-section__eyebrow">CONVERSATIONS</span><h2>Recent sessions</h2></div>
                    {chatHost?.listProjectChats ? <button type="button" className="aw-project-text-action" onClick={() => setPanel("sessions")}>View all <ArrowRight size={14}/></button> : null}
                  </header>
                  <section className="aw-project-sessions" aria-label="Project sessions">
                    {pinnedChats.length ? (
                      <div className="aw-project-sessions__group">
                        <h3>Pinned</h3>
                        {pinnedChats.map((chat) => (
                          <button key={chat.id} type="button" className="aw-project-session" onClick={() => onNavigate("/chats/" + encodeURIComponent(chat.id))}>
                            <span className="aw-project-session__marker"><Star size={13} fill="currentColor"/></span>
                            <span className="aw-project-session__title">{chat.title}</span>
                            <span className="aw-project-session__date">{timeAgo(new Date(chat.updatedAt).toISOString())}</span>
                            <ArrowUpRight size={14}/>
                          </button>
                        ))}
                      </div>
                    ) : null}
                    <div className="aw-project-sessions__group">
                      {pinnedChats.length ? <h3>Recent</h3> : null}
                      {chatsLoading ? <p className="aw-project-sessions__empty">Loading project sessions…</p> : recentChats.length ? (
                        recentChats.slice(0, 5).map((chat) => (
                          <button key={chat.id} type="button" className="aw-project-session" onClick={() => onNavigate("/chats/" + encodeURIComponent(chat.id))}>
                            <span className="aw-project-session__marker"><MessageSquarePlus size={13}/></span>
                            <span className="aw-project-session__title">{chat.title}</span>
                            <span className="aw-project-session__date">{timeAgo(new Date(chat.updatedAt).toISOString())}</span>
                            <ArrowUpRight size={14}/>
                          </button>
                        ))
                      ) : !pinnedChats.length ? (
                        <div className="aw-project-sessions__empty-state"><MessageSquarePlus size={18}/><span><strong>No sessions yet</strong><small>Start a session above and it will appear here.</small></span></div>
                      ) : <p className="aw-project-sessions__empty">No recent sessions outside your pinned list.</p>}
                    </div>
                  </section>
                </section>
              </main>

              <aside className="aw-project-sidebar" aria-label="Project details and resources">
                <section className="aw-project-sidebar-card aw-project-resources">
                  <header><h2>Project resources</h2><span>WORKSPACE</span></header>
                  <button type="button" className="aw-project-resource-row" onClick={() => setPanel("instructions")}>
                    <span className="aw-project-resource-row__icon"><FileText size={16}/></span>
                    <span><strong>Instructions</strong><small>{project.description || project.objective ? "Guidance and objectives" : "Add project guidance"}</small></span>
                    <small>{project.description || project.objective ? "View" : "Add"}</small>
                  </button>
                  <button type="button" className="aw-project-resource-row" onClick={() => setPanel("context")}>
                    <span className="aw-project-resource-row__icon"><FolderOpen size={16}/></span>
                    <span><strong>Context & files</strong><small>{projectArtifacts.length ? `${projectArtifacts.length} linked files` : "Files and project links"}</small></span>
                    <small>Open</small>
                  </button>
                  <button type="button" className="aw-project-resource-row" onClick={() => setPanel("memory")}>
                    <span className="aw-project-resource-row__icon"><GitBranch size={16}/></span>
                    <span><strong>Memory & rules</strong><small>{insights?.rules?.title || "Project-specific knowledge"}</small></span>
                    <small>{insights?.rules ? "View" : "Review"}</small>
                  </button>
                  <button type="button" className="aw-project-resource-row" onClick={() => setPanel("scheduled")}>
                    <span className="aw-project-resource-row__icon"><CalendarClock size={16}/></span>
                    <span><strong>Schedule</strong><small>{upcoming.length ? `${upcoming.length} upcoming item${upcoming.length === 1 ? "" : "s"}` : "Project events and milestones"}</small></span>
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
            emptyMessage="No registered files are associated with this project yet. Attach files from the Media Library — only explicitly linked project files appear here."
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
        <Drawer title="Instructions" onClose={() => setPanel(null)}>
          <div className="aw-project-panel-content">
            <p>Project guidance is shown here from the saved project description and objective. These fields are not automatically inserted into new sessions.</p>
            <section><strong>Objective</strong><p>{project.objective || "No project objective added yet."}</p></section>
            <section><strong>Description</strong><p>{project.description || "No project description added yet."}</p></section>
            {canEdit ? <button type="button" className="aw-btn aw-btn--primary" onClick={editProject}>Edit project details</button> : null}
          </div>
        </Drawer>
      ) : null}

      {panel === "context" ? (
        <Drawer title="Context" onClose={() => setPanel(null)}>
          <div className="aw-project-panel-content">
            <p>Only explicitly associated files and project links appear here. Nothing is inferred from filenames or injected into a session automatically.</p>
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
            ) : <p className="aw-project-panel-content__empty">No files are explicitly linked to this project yet.</p>}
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
        <Drawer title="Scheduled" onClose={() => setPanel(null)} footer={actions.createEvent ? <button type="button" className="aw-btn aw-btn--primary" onClick={openNewEvent}><Plus size={14}/> Add event</button> : undefined}>
          <div className="aw-project-panel-content">
            {upcoming.length ? upcoming.map((event) => (
              <button key={event.id} type="button" className="aw-project-scheduled-item" onClick={() => { setPanel(null); setEventEditor({ event }); }}>
                <span><strong>{event.title}</strong><small>{formatDate(event.start)} · {new Date(event.start).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</small></span>
                <ArrowUpRight size={14}/>
              </button>
            )) : <p className="aw-project-panel-content__empty">Nothing scheduled for this project yet.</p>}
          </div>
        </Drawer>
      ) : null}

      {panel === "sessions" ? (
        <Drawer title="Project sessions" onClose={() => setPanel(null)}>
          {chatHost ? <ProjectChatsPanel projectId={project.id} host={chatHost} onNavigate={onNavigate}/> : <p>No project chat connection is available.</p>}
        </Drawer>
      ) : null}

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
