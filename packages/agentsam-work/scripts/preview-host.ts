import type {
  WorkCalendarEvent,
  WorkEventInput,
  WorkHost,
  WorkProject,
  WorkProjectChat,
  WorkProjectInput,
  WorkSnapshot,
  WorkTicket,
  WorkTicketInput,
} from "../src/contracts/index";
import { populatedWorkFixture } from "../test/fixtures/work-host";

const STORAGE_KEY = "agentsam-work-curation-preview-v2";
const PROJECT_ACCENTS = ["#7561ed", "#2f8f83", "#d18b38", "#477ac7", "#b65c82", "#65758b"];
const CHAT_STORAGE_KEY = "agentsam-work-preview-project-chats-v1";
const PREVIEW_NAV: WorkSnapshot["nav"] = [
  { id: "projects", label: "Projects", href: "/projects", group: "work" },
];

function freshSnapshot(): WorkSnapshot {
  const seed = structuredClone(populatedWorkFixture);
  const updateOffsets = [23, 4 * 24, 11 * 24, 3 * 24, 8 * 24, 2 * 24, 16 * 24];
  return {
    ...seed,
    projects: seed.projects.map((project, index) => ({
      ...project,
      updatedAt: new Date(Date.now() - (updateOffsets[index] ?? 24) * 60 * 60 * 1000).toISOString(),
    })),
    fixtureName: "agentsam-work-curation-preview",
    source: "local",
    nav: PREVIEW_NAV,
    capabilities: {
      projects: { create: true, update: true, delete: true },
      tickets: { create: true, update: true, delete: true },
      calendar: { create: true, update: true, delete: true },
      googleCalendar: false,
    },
  };
}

function loadStoredSnapshot(): { snapshot: WorkSnapshot; stored: boolean } {
  const initial = freshSnapshot();
  if (typeof window === "undefined") return { snapshot: initial, stored: false };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { snapshot: initial, stored: false };
    const stored = JSON.parse(raw) as Partial<WorkSnapshot>;
    if (!Array.isArray(stored.projects) || !Array.isArray(stored.tickets) || stored.projects.length === 0) {
      return { snapshot: initial, stored: false };
    }
    return {
      snapshot: {
        ...initial,
        ...stored,
        fixtureName: initial.fixtureName,
        source: "local",
        nav: PREVIEW_NAV,
        capabilities: initial.capabilities,
      },
      stored: true,
    };
  } catch {
    return { snapshot: initial, stored: false };
  }
}

function projectInitials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase() || "PR";
}

function newId(prefix: string): string {
  return `${prefix}_${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`}`;
}

export type PreviewWorkHost = WorkHost & { reset(): void };

/**
 * Read-only hydration from the authenticated Local Studio Work snapshot;
 * every mutation below is kept in this browser's localStorage.
 */
export function createPreviewWorkHost(): PreviewWorkHost {
  const loaded = loadStoredSnapshot();
  let current = loaded.snapshot;
  let hasStoredSnapshot = loaded.stored;
  let localMutated = false;
  let hydration: Promise<void> | null = null;
  let projectChats: Record<string, WorkProjectChat[]> = {};
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(CHAT_STORAGE_KEY);
      if (raw) projectChats = JSON.parse(raw) as Record<string, WorkProjectChat[]>;
    } catch {
      projectChats = {};
    }
  }

  const persistChats = () => {
    if (typeof window === "undefined") return;
    try { window.localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(projectChats)); } catch { /* Preview remains usable without storage. */ }
  };

  const persist = () => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
      hasStoredSnapshot = true;
    } catch {
      // Keep the preview usable in private browsing or storage-restricted contexts.
    }
  };

  const hydrateFromLocalStudio = async () => {
    if (hasStoredSnapshot || typeof window === "undefined") return;
    if (!hydration) {
      hydration = (async () => {
        try {
          const response = await fetch("/api/work/snapshot?surface=projects", {
            credentials: "same-origin",
            cache: "no-store",
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(3500),
          });
          if (!response.ok) throw new Error("work_snapshot_" + response.status);
          const payload = await response.json();
          const remote = payload?.snapshot as Partial<WorkSnapshot> | undefined;
          if (!remote || !Array.isArray(remote.projects) || !Array.isArray(remote.tickets)) {
            throw new Error("work_snapshot_shape_invalid");
          }
          if (remote.projects.length === 0) throw new Error("work_snapshot_empty_using_preview_seed");
          if (localMutated) return;
          const localDefaults = freshSnapshot();
          current = {
            ...localDefaults,
            ...remote,
            fixtureName: localDefaults.fixtureName,
            source: "local",
            nav: PREVIEW_NAV,
            capabilities: localDefaults.capabilities,
          };
          persist();
          window.dispatchEvent(new Event("agentsam:work-refresh"));
          console.info(`[AgentSam Work preview] Loaded ${current.projects.length} account-owned projects; edits remain browser-local.`);
        } catch (error) {
          console.info("[AgentSam Work preview] Local Studio snapshot unavailable; using the preview seed.", error);
        }
      })();
    }
    await hydration;
  };

  const refreshProjectTicketCounts = (projectId: string | null | undefined) => {
    if (!projectId) return;
    const project = current.projects.find((item) => item.id === projectId);
    if (!project) return;
    const linked = current.tickets.filter((ticket) => ticket.project === projectId);
    project.totalTasks = linked.length;
    project.openTasks = linked.filter((ticket) => ticket.status !== "shipped" && ticket.status !== "abandoned").length;
  };

  const commit = () => {
    localMutated = true;
    current = {
      ...current,
      fixtureName: "agentsam-work-curation-preview",
      source: "local",
      nav: PREVIEW_NAV,
    };
    persist();
  };

  return {
    async snapshot() {
      // Render the curated preview immediately. Account data can replace it
      // asynchronously; WorkProduct listens for the refresh event below.
      if (!hasStoredSnapshot && typeof window !== "undefined") void hydrateFromLocalStudio();
      return structuredClone(current);
    },

    async listProjectChats(projectId: string) {
      return structuredClone(projectChats[projectId] ?? []);
    },

    async listAssignableChats() {
      return Object.entries(projectChats).flatMap(([workProjectId, chats]) =>
        chats.map((chat) => ({ ...structuredClone(chat), workProjectId })),
      );
    },

    async assignProjectChat(chatId: string, projectId: string | null) {
      let selected: WorkProjectChat | undefined;
      for (const [ownerId, chats] of Object.entries(projectChats)) {
        const found = chats.find((chat) => chat.id === chatId);
        if (found) selected = found;
        projectChats[ownerId] = chats.filter((chat) => chat.id !== chatId);
      }
      if (selected && projectId) projectChats[projectId] = [selected, ...(projectChats[projectId] ?? [])];
      persistChats();
    },

    async createProjectChat(projectId: string, initialMessage = "") {
      const message = initialMessage.trim();
      const chat: WorkProjectChat = {
        id: newId("preview_chat"),
        title: message ? message.replace(/\s+/g, " ").slice(0, 72) : "New session",
        updatedAt: Date.now(),
        messageCount: message ? 1 : 0,
        starred: false,
      };
      projectChats[projectId] = [chat, ...(projectChats[projectId] ?? [])];
      persistChats();
      return chat.id;
    },

    async createProject(input: WorkProjectInput & { name: string }) {
      const now = new Date().toISOString();
      const project: WorkProject = {
        id: newId("preview_project"),
        name: input.name.trim(),
        description: input.description ?? "",
        projectType: input.projectType ?? "internal-tool",
        status: input.status ?? "discovery",
        progress: input.progress ?? 0,
        coverImageUrl: input.coverImageUrl ?? null,
        initials: projectInitials(input.name),
        accent: input.accent ?? PROJECT_ACCENTS[current.projects.length % PROJECT_ACCENTS.length],
        githubRepo: input.githubRepo ?? null,
        branch: input.branch ?? null,
        objective: input.objective ?? null,
        clientName: input.clientName ?? null,
        clientId: input.clientId ?? null,
        domain: input.domain ?? null,
        launchDate: input.launchDate ?? null,
        priority: input.priority ?? 0,
        tags: input.tags ?? [],
        starred: input.starred ?? false,
        openTasks: 0,
        totalTasks: 0,
        trackedMinutes: 0,
        updatedAt: now,
      };
      current.projects = [project, ...current.projects];
      current.currentProjectId = project.id;
      commit();
      return project;
    },

    async updateProject(id: string, patch: WorkProjectInput) {
      const existing = current.projects.find((project) => project.id === id);
      if (!existing) throw new Error("Project not found in this local preview");
      const next: WorkProject = {
        ...existing,
        ...patch,
        name: patch.name?.trim() || existing.name,
        initials: patch.name ? projectInitials(patch.name) : existing.initials,
        updatedAt: new Date().toISOString(),
      };
      current.projects = current.projects.map((project) => project.id === id ? next : project);
      commit();
      return next;
    },

    async deleteProject(id: string, options?: { hard?: boolean }) {
      if (options?.hard) {
        current.projects = current.projects.filter((project) => project.id !== id);
        current.tickets = current.tickets.filter((ticket) => ticket.project !== id);
        if (current.currentProjectId === id) current.currentProjectId = current.projects[0]?.id ?? "";
      } else {
        current.projects = current.projects.map((project) => project.id === id
          ? { ...project, status: "archived", updatedAt: new Date().toISOString() }
          : project);
      }
      commit();
    },

    async createEvent(input: WorkEventInput & { title: string; start: string }) {
      const event: WorkCalendarEvent = {
        id: newId("preview_event"),
        title: input.title.trim(),
        description: input.description ?? null,
        location: input.location ?? null,
        type: input.type ?? "task",
        start: input.start,
        end: input.end ?? new Date(Date.parse(input.start) + 60 * 60_000).toISOString(),
        allDay: input.allDay ?? false,
        status: input.status ?? "scheduled",
        color: input.color ?? null,
        priority: input.priority ?? "normal",
        projectId: input.projectId ?? null,
        clientId: input.clientId ?? null,
        source: "primary",
        readOnly: false,
      };
      current.calendar = [...(current.calendar ?? []), event];
      commit();
      return event;
    },

    async updateEvent(id: string, patch: WorkEventInput) {
      const existing = current.calendar.find((event) => event.id === id);
      if (!existing || existing.readOnly) throw new Error("Calendar event is not editable in this local preview");
      const updated: WorkCalendarEvent = { ...existing, ...patch, id, source: "primary", readOnly: false };
      current.calendar = current.calendar.map((event) => event.id === id ? updated : event);
      commit();
      return updated;
    },

    async deleteEvent(id: string) {
      const existing = current.calendar.find((event) => event.id === id);
      if (existing?.readOnly) throw new Error("Synced calendar events cannot be deleted in this local preview");
      current.calendar = current.calendar.filter((event) => event.id !== id);
      commit();
    },

    async createTicket(input: WorkTicketInput & { title: string }) {
      const now = Math.floor(Date.now() / 1000);
      const ticket: WorkTicket = {
        id: newId("preview_ticket"),
        title: input.title.trim(),
        description: input.description ?? null,
        status: input.status ?? "backlog",
        priority: input.priority ?? "medium",
        project: input.project ?? null,
        clientId: input.clientId ?? null,
        tags: input.tags ?? [],
        blockedBy: input.blockedBy ?? [],
        blocks: input.blocks ?? [],
        surface: input.surface ?? "projects",
        statusReason: input.statusReason ?? null,
        parentId: input.parentId ?? null,
        startAt: input.startAt ?? null,
        dueAt: input.dueAt ?? null,
        closedAt: null,
        estimatedMinutes: input.estimatedMinutes ?? null,
        percentComplete: input.percentComplete ?? 0,
        ownerKind: input.ownerKind ?? "user",
        ownerRef: input.ownerRef ?? null,
        createdAt: now,
        updatedAt: now,
      };
      current.tickets = [ticket, ...current.tickets];
      refreshProjectTicketCounts(ticket.project);
      commit();
      return ticket;
    },

    async updateTicket(id: string, patch: WorkTicketInput) {
      const existing = current.tickets.find((ticket) => ticket.id === id);
      if (!existing) throw new Error("Ticket not found in this local preview");
      const next = { ...existing, ...patch, updatedAt: Math.floor(Date.now() / 1000) };
      current.tickets = current.tickets.map((ticket) => ticket.id === id ? next : ticket);
      refreshProjectTicketCounts(existing.project);
      refreshProjectTicketCounts(next.project);
      commit();
      return next;
    },

    async deleteTicket(id: string) {
      const ticket = current.tickets.find((item) => item.id === id);
      current.tickets = current.tickets.filter((item) => item.id !== id);
      refreshProjectTicketCounts(ticket?.project);
      commit();
    },

    reset() {
      current = freshSnapshot();
      hasStoredSnapshot = false;
      localMutated = false;
      hydration = null;
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(STORAGE_KEY);
        window.localStorage.removeItem(CHAT_STORAGE_KEY);
        projectChats = {};
      }
    },
  };
}
