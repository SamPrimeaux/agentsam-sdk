import { CalendarPlus, FolderPlus, ListTodo, Settings, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  WorkArtifactCreateKind,
  WorkHost,
  WorkNavigate,
  WorkSnapshot,
  WorkSurfaceId,
  WorkTicketInput,
} from "../contracts/index";
import { WorkShell, type WorkShellPresentation } from "./WorkShell";
import { CalendarSurface } from "./surfaces/CalendarSurface";
import { TicketsSurface } from "./surfaces/TicketsSurface";
import { MailSurface } from "./surfaces/MailSurface";
import { ArtifactsSurface } from "./surfaces/ArtifactsSurface";
import { ProjectsSurface } from "./surfaces/ProjectsSurface";
import { WorkflowsSurface } from "./surfaces/WorkflowsSurface";
import { ProjectDetailSurface } from "./surfaces/ProjectDetailSurface";
import { TicketDetailSurface } from "./surfaces/TicketDetailSurface";
import type { WorkActions } from "./actions";
import { TicketEditor } from "./TicketEditor";
import { ProjectCreateDialog } from "./ProjectEditor";
import { EventEditor } from "./EventEditor";
import type { WorkTicket } from "../contracts/index";

const SNAPSHOT_CACHE = new WeakMap<WorkHost, Map<string, WorkSnapshot>>();
const SNAPSHOT_REQUESTS = new WeakMap<WorkHost, Map<string, Promise<WorkSnapshot>>>();

function snapshotBucket<T>(cache: WeakMap<WorkHost, Map<string, T>>, host: WorkHost) {
  let bucket = cache.get(host);
  if (!bucket) {
    bucket = new Map<string, T>();
    cache.set(host, bucket);
  }
  return bucket;
}

const EMPTY_LIVE_SNAPSHOT: WorkSnapshot = {
  fixtureName: "live",
  nav: [
    { id: "calendar", label: "Calendar", href: "/collaborate", group: "work" },
    { id: "tickets", label: "Tickets", href: "/tickets", group: "work" },
    { id: "mail", label: "Mail", href: "/mail", group: "work" },
    { id: "projects", label: "Projects", href: "/projects", group: "work" },
    { id: "artifacts", label: "Library", href: "/artifacts", group: "files" },
  ],
  tickets: [],
  artifacts: [],
  projects: [],
  mail: [],
  calendar: [],
  currentProjectId: "",
  ticketAnalytics: {
    completionRate: 0,
    avgCycleDays: 0,
    oldestActiveDays: 0,
  },
};

export function WorkProduct({
  host,
  surface,
  onNavigate,
  projectId,
  ticketId,
  presentation = "standalone",
  navCollapsed = false,
  onNavCollapsedChange,
  headerActions,
  knowledgeAction,
  onCreateArtifact,
  artifactView,
  artifactId,
  onClearArtifactFocus,
  navigationToggle,
  mediaLibraryHref,
  composerControls,
}: {
  host: WorkHost;
  surface: WorkSurfaceId;
  onNavigate: WorkNavigate;
  projectId?: string;
  ticketId?: string;
  presentation?: WorkShellPresentation;
  navCollapsed?: boolean;
  onNavCollapsedChange?: (collapsed: boolean) => void;
  /** Host extras shown beside the Projects header actions. */
  headerActions?: ReactNode;
  /** Host control for knowledge / codebase indexing on the project page. */
  knowledgeAction?: ReactNode;
  /** Start a new artifact in the appropriate lead-chat or specialist workspace. */
  onCreateArtifact?: (kind: WorkArtifactCreateKind) => void;
  /** Host-controlled Library filtering; shared with route-specific navigation. */
  artifactView?: 'all' | 'yours' | 'shared' | 'recent' | 'starred' | 'trash';
  artifactId?: string | null;
  onClearArtifactFocus?: () => void;
  /** Host-owned navigation toggle shown in the project breadcrumb header. */
  navigationToggle?: ReactNode;
  /** Host-owned route for uploading/selecting project images. */
  mediaLibraryHref?: string;
  /** Host-native model and execution controls for the project session composer. */
  composerControls?: ReactNode;
}) {
  const [range, setRange] = useState<{ from?: string; to?: string }>({});
  const calendarRange = surface === "calendar" && range.from ? range : {};
  const cacheKey = surface === "calendar" && range.from ? `calendar:${range.from}:${range.to}` : surface;
  const [openTicket, setOpenTicket] = useState<WorkTicket | "new" | null>(null);
  const [ticketDraftDefaults, setTicketDraftDefaults] = useState<WorkTicketInput | undefined>();
  const [quickCreate, setQuickCreate] = useState<null | "menu" | "project" | "ticket" | "event">(null);
  useEffect(() => {
    if (!openTicket) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenTicket(null);
        setTicketDraftDefaults(undefined);
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [openTicket]);
  useEffect(() => {
    if (quickCreate !== "menu") return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setQuickCreate(null); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [quickCreate]);
  const [snapshot, setSnapshot] = useState<WorkSnapshot>(() =>
    snapshotBucket(SNAPSHOT_CACHE, host).get(cacheKey) || { ...EMPTY_LIVE_SNAPSHOT },
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    const cache = snapshotBucket(SNAPSHOT_CACHE, host);
    const requests = snapshotBucket(SNAPSHOT_REQUESTS, host);
    const cached = cache.get(cacheKey);
    if (cached) {
      setSnapshot(cached);
      setSnapshotLoading(false);
    } else {
      setSnapshotLoading(true);
    }

    let request = requests.get(cacheKey);
    if (!request) {
      request = host.snapshot({ surface, ...calendarRange });
      requests.set(cacheKey, request);
    }

    request
      .then((next) => {
        cache.set(cacheKey, next);
        requests.delete(cacheKey);
        if (!cancelled) {
          setSnapshot(next);
          setSnapshotLoading(false);
        }
      })
      .catch((err: unknown) => {
        requests.delete(cacheKey);
        if (cancelled) return;
        const message =
          err instanceof Error ? err.message : typeof err === "string" ? err : "unavailable";
        setLoadError(message);
        setSnapshotLoading(false);
        if (!cache.has(cacheKey)) setSnapshot({ ...EMPTY_LIVE_SNAPSHOT });
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, host, surface]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshSnapshot = useCallback(async () => {
    setSnapshotLoading(true);
    try {
      const next = await host.snapshot({ surface, ...calendarRange });
      snapshotBucket(SNAPSHOT_CACHE, host).set(cacheKey, next);
      setSnapshot(next);
      setLoadError(null);
      return next;
    } catch (error) {
      const message = error instanceof Error ? error.message : typeof error === "string" ? error : "unavailable";
      setLoadError(message);
      throw error;
    } finally {
      setSnapshotLoading(false);
    }
  }, [cacheKey, host, surface]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onFocus = () => {
      void refreshSnapshot().catch(() => undefined);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("agentsam:work-refresh", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("agentsam:work-refresh", onFocus);
    };
  }, [refreshSnapshot]);

  const actions: WorkActions = useMemo(() => {
    const after = async <T,>(work: Promise<T>): Promise<T> => {
      const result = await work;
      await refreshSnapshot().catch(() => undefined);
      return result;
    };
    return {
      createTicket: host.createTicket ? (input) => after(host.createTicket!(input)) : undefined,
      updateTicket: host.updateTicket ? (id, patch) => after(host.updateTicket!(id, patch)) : undefined,
      deleteTicket: host.deleteTicket ? (id) => after(host.deleteTicket!(id)) : undefined,
      createProject: host.createProject ? (input) => after(host.createProject!(input)) : undefined,
      updateProject: host.updateProject ? (id, patch) => after(host.updateProject!(id, patch)) : undefined,
      deleteProject: host.deleteProject ? (id, options) => after(host.deleteProject!(id, options)) : undefined,
      createEvent: host.createEvent ? (input) => after(host.createEvent!(input)) : undefined,
      updateEvent: host.updateEvent ? (id, patch) => after(host.updateEvent!(id, patch)) : undefined,
      deleteEvent: host.deleteEvent ? (id) => after(host.deleteEvent!(id)) : undefined,
      scheduleTicket: host.createEvent
        ? (ticket) => {
            const hasDue = Boolean(ticket.dueAt);
            const start = hasDue
              ? new Date(Date.parse(ticket.dueAt as string) - 30 * 60_000)
              : new Date(Math.ceil((Date.now() + 3_600_000) / 3_600_000) * 3_600_000);
            const minutes = hasDue ? 30 : ticket.estimatedMinutes || 60;
            return after(
              host.createEvent!({
                title: ticket.title,
                type: "task",
                start: start.toISOString(),
                end: new Date(start.getTime() + minutes * 60_000).toISOString(),
              }),
            );
          }
        : undefined,
      refresh: async () => {
        await refreshSnapshot();
      },
    };
  }, [host, refreshSnapshot]);

  const lanes = useMemo(() => [...new Set(snapshot.tickets.map((t) => t.surface).filter(Boolean))].sort(), [snapshot.tickets]);

  const project = useMemo(() => {
    if (!snapshot) return null;
    const id = projectId || snapshot.currentProjectId;
    return snapshot.projects.find((candidate) => candidate.id === id) || snapshot.projects[0] || null;
  }, [projectId, snapshot]);

  // Hide duplicate Work rails: several legacy buttons had no handlers.
  // The functional navigation stays in MiniNav and the existing mobile dock.
  const rightRail = false;

  const authHint =
    loadError === "unauthorized"
      ? "The Work host rejected this snapshot request. Check the host access or session configuration."
      : loadError
        ? "Work snapshot unavailable (" + loadError + "). Showing an empty live surface — not sample fixture data."
        : null;

  return (
    <WorkShell
      nav={snapshot.nav}
      surface={surface}
      onNavigate={onNavigate}
      rightRail={rightRail}
      presentation={presentation}
      navCollapsed={navCollapsed}
      onNavCollapsedChange={onNavCollapsedChange}
      onQuickCreate={openTicket ? undefined : (surface === "projects" || surface === "project-detail" || surface === "tickets" || surface === "calendar"
        ? (actions.createTicket || actions.createProject || actions.createEvent ? () => setQuickCreate("menu") : undefined)
        : undefined)}
      trailing={
        host.openMailConnections ? (
          <button
            type="button"
            className="agentsam-work-toolbar-button"
            aria-label="Connections"
            title="Connections"
            onClick={() => void host.openMailConnections?.()}
          >
            <Settings size={15} />
          </button>
        ) : undefined
      }
    >
      {authHint ? (
        <div
          className="agentsam-work-empty"
          style={{ margin: "12px 16px 0", padding: "12px 14px", textAlign: "left" }}
          data-work-load-error={loadError || undefined}
        >
          <strong style={{ display: "block", fontSize: 13 }}>{authHint}</strong>
        </div>
      ) : null}
      {snapshot.source === "local" && presentation !== "embedded" ? (
        <div className="aw-pill" style={{ margin: "10px 16px 0" }} data-tone="accent">Local workspace on this device</div>
      ) : null}
      <div className="aw-work-content-layout" data-surface={surface} data-ticket-open={openTicket ? "true" : "false"}>
        <div className="aw-work-content-primary">
      {surface === "calendar" ? (
        <CalendarSurface
          events={snapshot.calendar}
          tickets={snapshot.tickets}
          projects={snapshot.projects}
          capabilities={snapshot.capabilities?.calendar}
          actions={actions}
          onRangeChange={(from, to) => setRange((prev) => (prev.from === from && prev.to === to ? prev : { from, to }))}
          onOpenTicket={setOpenTicket}
          onNavigate={onNavigate}
        />
      ) : null}
      {surface === "tickets" ? (
        <TicketsSurface
          tickets={snapshot.tickets}
          analytics={snapshot.ticketAnalytics}
          projects={snapshot.projects}
          capabilities={snapshot.capabilities?.tickets}
          onCreate={actions.createTicket}
          onUpdate={actions.updateTicket}
          onDelete={actions.deleteTicket}
          onSchedule={actions.scheduleTicket}
          onRefresh={actions.refresh}
          onOpenTicket={setOpenTicket}
          onCreateTicket={() => setOpenTicket("new")}
        />
      ) : null}
      {surface === "artifact-tickets" ? (
        ticketId ? (
          snapshot.tickets.find((ticket) => ticket.id === ticketId) ? (
            <TicketDetailSurface
              ticket={snapshot.tickets.find((ticket) => ticket.id === ticketId)!}
              onNavigate={onNavigate}
            />
          ) : (
            <div className="agentsam-work-empty">Ticket not found.</div>
          )
        ) : (
          <TicketsSurface
            tickets={snapshot.tickets}
            analytics={snapshot.ticketAnalytics}
            projects={snapshot.projects}
            onOpenTicket={(ticket) =>
              onNavigate("/artifacts/tickets/" + encodeURIComponent(ticket.id))
            }
          />
        )
      ) : null}
      {surface === "mail" ? (
        <MailSurface
          messages={snapshot.mail}
          addresses={snapshot.mailAddresses || []}
          connections={snapshot.mailConnections || []}
          activeConnectionId={snapshot.activeMailConnectionId}
          loading={snapshotLoading && !loadError}
          error={loadError}
          onRefresh={async () => { await refreshSnapshot(); }}
          onSelectConnection={
            host.selectMailConnection
              ? async (connectionId) => {
                  await host.selectMailConnection?.(connectionId);
                  await refreshSnapshot();
                }
              : undefined
          }
          onConnectProvider={host.connectMail}
          onDisconnectConnection={
            host.disconnectMail
              ? async (connectionId) => {
                  await host.disconnectMail?.(connectionId);
                  await refreshSnapshot();
                }
              : undefined
          }
          onOpenConnections={host.openMailConnections}
          onOpenEmailOperations={host.openEmailOperations}
          onArchive={
            host.archiveMail
              ? async (id) => {
                  await host.archiveMail?.(id, snapshot.activeMailConnectionId || undefined);
                  await refreshSnapshot();
                }
              : undefined
          }
          onStar={
            host.starMail
              ? async (id, starred) => {
                  await host.starMail?.(id, starred, snapshot.activeMailConnectionId || undefined);
                  await refreshSnapshot();
                }
              : undefined
          }
          onSend={
            host.sendMail
              ? async (input) => {
                  await host.sendMail?.(input, snapshot.activeMailConnectionId || undefined);
                  await refreshSnapshot();
                }
              : undefined
          }
          onLoadThread={host.getMailThread ? async (threadId) => {
            const connectionId = snapshot.activeMailConnectionId ?? null;
            const thread = await host.getMailThread!(threadId);
            // The thread read marks inbound messages as read on the host.
            // Reflect only that confirmed mutation, not an inbox-sized fetch.
            // A completion from an obsolete mailbox must never alter the next.
            if (thread.id === threadId && !thread.messages.some((message) => message.threadId && message.threadId !== threadId)) {
              const markRead = (current: WorkSnapshot): WorkSnapshot => {
                if ((current.activeMailConnectionId ?? null) !== connectionId ||
                    !current.mail.some((message) => message.threadId === threadId && message.unread)) return current;
                return { ...current, mail: current.mail.map((message) =>
                  message.threadId === threadId && message.unread ? { ...message, unread: false } : message) };
              };
              setSnapshot(markRead);
              const cache = snapshotBucket(SNAPSHOT_CACHE, host);
              const cached = cache.get(cacheKey);
              if (cached) cache.set(cacheKey, markRead(cached));
            }
            return thread;
          } : undefined}
        />
      ) : null}
      {surface === "workflows" ? <WorkflowsSurface
        items={snapshot.workflows ?? []}
        loading={snapshotLoading && !loadError}
        error={loadError}
        onOpen={host.openWorkflow}
        onCreate={host.createWorkflowDraft ? async () => {
          const created = await host.createWorkflowDraft?.();
          await refreshSnapshot().catch(() => undefined);
          return created;
        } : undefined}
        onRun={host.runWorkflow ? async (workflow) => {
          await host.runWorkflow?.(workflow);
          await refreshSnapshot().catch(() => undefined);
        } : undefined}
        onRetry={() => { void refreshSnapshot().catch(() => undefined); }}
      /> : null}
      {surface === "artifacts" ? <ArtifactsSurface
        artifacts={snapshot.artifacts}
        initialFocusedId={artifactId}
        onClearFocus={onClearArtifactFocus}
        onCreateArtifact={onCreateArtifact}
        onOpenArtifact={host.openArtifact}
        onRefresh={async () => { await refreshSnapshot(); }}
        initialSource={(() => {
          if (typeof window === "undefined") return "all";
          const value = new URLSearchParams(window.location.search).get("source");
          return value === "r2" || value === "local" || value === "google-drive" || value === "shared-drives" || value === "artifacts" || value === "cf_images" || value === "stream"
            ? value : "all";
        })()}
        initialView={(() => {
          if (artifactView) return artifactView;
          if (typeof window === "undefined") return "all";
          const value = new URLSearchParams(window.location.search).get("view");
          return value === "yours" || value === "recent" || value === "starred" || value === "trash" || value === "shared"
            ? value : "all";
        })()}
      /> : null}
      {surface === "projects" ? (
        <ProjectsSurface
          projects={snapshot.projects}
          loading={snapshotLoading && !loadError}
          tickets={snapshot.tickets}
          artifacts={snapshot.artifacts}
          onOpenTicket={setOpenTicket}
          capabilities={snapshot.capabilities?.projects}
          actions={actions}
          onNavigate={onNavigate}
          headerActions={headerActions}
          mediaLibraryHref={mediaLibraryHref}
          onRefreshAssets={actions.refresh}
        />
      ) : null}
      {surface === "project-detail" && project ? (
        <ProjectDetailSurface
          project={project}
          projects={snapshot.projects}
          tickets={snapshot.tickets}
          events={snapshot.calendar}
          artifacts={snapshot.artifacts}
          capabilities={snapshot.capabilities}
          actions={actions}
          onNavigate={onNavigate}
          onOpenTicket={(ticket) => { setTicketDraftDefaults(undefined); setOpenTicket(ticket); }}
          onCreateTicket={(defaults) => {
            setTicketDraftDefaults(defaults ?? (project ? { project: project.id } : undefined));
            setOpenTicket("new");
          }}
          chatHost={host}
          knowledgeAction={knowledgeAction}
          navigationToggle={navigationToggle}
          mediaLibraryHref={mediaLibraryHref}
          composerControls={composerControls}
        />
      ) : null}
        </div>
      {openTicket ? (
        <TicketEditor
          key={openTicket === "new" ? "create-ticket" : openTicket.id}
          ticket={openTicket === "new" ? null : snapshot.tickets.find((t) => t.id === openTicket.id) || openTicket}
          defaults={openTicket === "new" && project && surface === "project-detail" ? { project: project.id, ...(ticketDraftDefaults ?? {}) } : undefined}
          projects={snapshot.projects}
          lanes={lanes}
          canSave={openTicket === "new" ? Boolean(actions.createTicket) : (snapshot.capabilities?.tickets.update ?? Boolean(actions.updateTicket))}
          canDelete={openTicket !== "new" && (snapshot.capabilities?.tickets.delete ?? Boolean(actions.deleteTicket))}
          onClose={() => { setOpenTicket(null); setTicketDraftDefaults(undefined); }}
          onSave={async (input) => {
            if (openTicket === "new") await actions.createTicket?.(input);
            else await actions.updateTicket?.(openTicket.id, input);
          }}
          onDelete={openTicket !== "new" && actions.deleteTicket ? async () => { await actions.deleteTicket?.(openTicket.id); } : undefined}
          onSchedule={openTicket !== "new" && actions.scheduleTicket ? async () => { await actions.scheduleTicket?.(openTicket); } : undefined}
        />
      ) : null}
      </div>
      {quickCreate === "menu" ? (
        <div className="aw-quick-create-overlay" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setQuickCreate(null);
        }}>
          <section className="aw-quick-create-sheet" role="dialog" aria-modal="true" aria-label="Create new work">
            <div className="aw-quick-create-head">
              <strong>Create new</strong>
              <button type="button" className="aw-quick-close" aria-label="Close" onClick={() => setQuickCreate(null)}><X size={20}/></button>
            </div>
            {actions.createTicket ? <button type="button" className="aw-quick-option" onClick={() => { setQuickCreate(null); setOpenTicket("new"); }}>
              <ListTodo size={21}/><span><strong>New task</strong><small>Capture work, priority and due date</small></span>
            </button> : null}
            {actions.createProject ? <button type="button" className="aw-quick-option" onClick={() => setQuickCreate("project")}>
              <FolderPlus size={21}/><span><strong>New project</strong><small>Organize a new development outcome</small></span>
            </button> : null}
            {actions.createEvent ? <button type="button" className="aw-quick-option" onClick={() => setQuickCreate("event")}>
              <CalendarPlus size={21}/><span><strong>New calendar event</strong><small>Schedule a dedicated work session</small></span>
            </button> : null}
          </section>
        </div>
      ) : null}
      {quickCreate === "project" && actions.createProject ? (
        <ProjectCreateDialog
          onClose={() => setQuickCreate(null)}
          onSave={async (input, files) => {
            const project = await actions.createProject?.(input);
            if (!project) throw new Error("The project could not be created.");
            if (!files.length) return;
            if (!project.accountId || !host.stageProjectContextFiles) {
              await actions.deleteProject?.(project.id, { hard: true }).catch(() => undefined);
              throw new Error("Project file storage is unavailable for this account.");
            }
            try {
              await host.stageProjectContextFiles(project.id, files, project.accountId);
              await actions.refresh?.();
            } catch (error) {
              await actions.deleteProject?.(project.id, { hard: true }).catch(() => undefined);
              throw error;
            }
          }}
        />
      ) : null}
      {quickCreate === "event" && actions.createEvent ? (
        <EventEditor
          event={null}
          projects={snapshot.projects}
          canSave={true}
          canDelete={false}
          onClose={() => setQuickCreate(null)}
          onSave={async (input) => { await actions.createEvent?.(input); }}
        />
      ) : null}
    </WorkShell>
  );
}
