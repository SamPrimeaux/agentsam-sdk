import { persistedDraftReferences } from '../content/resource-draft-refs';
import type { CloudRepo } from "./repo-tools";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { AgentRunMode } from "@inneranimalmedia/agentsam-contracts";
import { addCapabilityReference, validCapabilityReferences, type ComposerCapabilityReference } from "./composer-capability-reference";
import { getCurrentUserSnapshot } from "@/lib/auth/use-current-user";
import type { ChatAttachmentReference } from "@/lib/content/chat-images";
import { persist, createJSONStorage } from "zustand/middleware";
import { titleFromText, uid } from "@/lib/utils";
import { extractArtifacts, mergeArtifacts } from "@/lib/work/files";
import { DEFAULT_SELECTION, type StudioModelSelection } from "@/lib/work/models";
import { emptyDeploy, newEmptyProject, newFilesystemProject } from "@/lib/work/project-factory";
import { emptyGit } from "@/lib/work/git";
import { isLegacyTutorialProject, pickRestoredProjectId } from "@/lib/work/workspace-restore";
import { normalizeSideDock, reorderSideTabs, shouldRestoreSideStageOnStartup, type SideDock } from "@/lib/work/side-stage-layout";
import { streamChat } from "@/lib/work/stream";
import { isOffline } from "@/lib/connectivity";
import { saveAccountChatTranscript } from "@/lib/work/account-chats";
import { selectStudioWorkspaceForTurn } from "@inneranimalmedia/agentsam-local-shared/studio-chat-policy";
import { localStudioRuntimeVisuals } from "@/lib/runtime-visuals/local-studio-runtime";
import { DEFAULT_LOCAL_WORKSPACE_URL } from "@/lib/work/workspace-fs";
import { selectProjectTrails } from "./thread-selectors";
import { creationPrompt, formatCreationSkill, restoreCreationDrafts, type CreationSkill } from "./creation-skill";
import type {
  Artifact,
  ChatMessage,
  NavView,
  OfflineQueuedSend,
  Project,
  SideKind,
  SideTab,
  Chat,
  WorkGoal,
} from "@inneranimalmedia/agentsam-local-shared";

const WELCOME_ID = "chat-studio";

const WELCOME_MESSAGE: ChatMessage = {
  id: "welcome-msg",
  role: "assistant",
  content:
    "You are in AgentSam Work.\n\nPair this computer with AgentSam to browse real files and open native terminals.\n\nWhat are you working on?",
  createdAt: 1_746_000_000_000,
};

const STARTER_CHAT: Chat = {
  id: WELCOME_ID,
  title: "Studio",
  createdAt: 1_746_000_000_000,
  updatedAt: 1_746_000_000_000,
  pinned: false,
  messages: [WELCOME_MESSAGE],
  files: [],
  projectId: "",
};

export type StudioApplication = "agentsam" | "code";
export type WorkSurface = "chat" | "terminal" | "preview";

function normalizeWorkspaceRuntimeUrl(value: string | null | undefined): string | null {
  const normalized = (value || "").replace(/\/$/, "");
  if (normalized === "http://127.0.0.1:3099" || normalized === "http://localhost:3099") {
    return DEFAULT_LOCAL_WORKSPACE_URL;
  }
  return value ?? null;
}

function normalizeProject(raw: Project): Project {
  return {
    id: raw.id,
    name: raw.name || "Untitled",
    description: raw.description || "",
    createdAt: raw.createdAt || Date.now(),
    updatedAt: raw.updatedAt || Date.now(),
    kind: raw.kind === "filesystem" ? "filesystem" : "scratch",
    workspaceRoot: raw.workspaceRoot ?? null,
    runtimeBaseUrl: raw.kind === "filesystem" ? normalizeWorkspaceRuntimeUrl(raw.runtimeBaseUrl) : raw.runtimeBaseUrl ?? null,
    workspaceId: raw.workspaceId ?? null,
    runtimeCapability: raw.runtimeCapability ?? null,
    files: (raw.files ?? []).map((f) => ({
      kind: "code" as const,
      origin: "editor" as const,
      ...f,
    })),
    dirs: raw.dirs ?? [],
    git: raw.git ?? emptyGit(),
    deploy: { ...emptyDeploy(), ...raw.deploy },
    cwd: raw.cwd || "/",
    pinned: raw.pinned,
  };
}

const aborts = new Map<string, AbortController>();

function newChat(partial?: Partial<Chat>): Chat {
  const now = Date.now();
  return {
    id: uid(),
    title: "New chat",
    createdAt: now,
    updatedAt: now,
    pinned: false,
    messages: [],
    files: [],
    projectId: "",
    ...partial,
  };
}

const SIDE_TITLES: Record<SideKind, string> = {
  chat: "Co-worker",
  browser: "Browser",
  files: "Files",
  terminal: "Terminal",
  artifacts: "Artifacts",
  deploy: "Ship",
  app: "PrimeTech",
  media: "MovieMode",
  goal: "Edit goal",
  database: "Database",
  apps: "Apps",
  newtab: "New tab",
  item: "Item",
  design: "Canvas",
  data: "Data",
  plugin: "Plugin",
  companion: "Companion",
  "document-preview": "Document preview",
};

/** Tools that keep one tab; opening them again focuses the existing tab. */
const SINGLETON_SIDE_KINDS = new Set<SideKind>([
  "files", "artifacts", "deploy", "goal", "terminal", "database", "apps", "design", "plugin", "companion", "document-preview",
]);

function newSideTab(kind: SideKind, extra?: Partial<SideTab>): SideTab {
  return {
    id: uid(),
    kind,
    title: SIDE_TITLES[kind],
    ephemeral: false,
    messages: [],
    parentChatId: null,
    keptChatId: null,
    url: "",
    srcdoc: null,
    fileId: null,
    history: [],
    historyIndex: -1,
    reportToLead: kind === "chat",
    icon: null,
    item: null,
    ...extra,
  };
}

function excerptOf(chat: Chat | undefined) {
  if (!chat) return null;
  const slice = chat.messages.filter((m) => m.role !== "system").slice(-8);
  if (!slice.length) return null;
  return slice
    .map((m) => `${m.role === "user" ? "Lead user" : "Lead agent"}: ${m.content.slice(0, 800)}`)
    .join("\n\n");
}

function workspacePayload(project: Project | null | undefined) {
  if (!project) return [];
  return project.files
    .filter((f) => f.origin !== "deploy")
    .slice(0, 24)
    .map((f) => ({
      path: f.path,
      content: f.content.slice(0, 2500),
    }));
}

const RUN_MODES = new Set<AgentRunMode>(["ask", "plan", "agent", "debug", "multitask"]);

export function defaultRunModeForTarget(targetKind: "chat" | "side"): AgentRunMode {
  return targetKind === "side" ? "ask" : "agent";
}

function normalizedRunModes(value: unknown): Record<string, AgentRunMode> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, AgentRunMode] => typeof entry[1] === "string" && RUN_MODES.has(entry[1] as AgentRunMode),
    ),
  );
}

type FollowupQueuedSend = {
  id: string;
  targetId: string;
  targetKind: "chat" | "side";
  text: string;
  projectId: string;
  modelSelection: StudioModelSelection;
  runMode: AgentRunMode;
  createdAt: number;
  annotations?: PendingAnnotation[];
  creationSkill?: CreationSkill;
};

/** Unsent composer resources survive Chat / Work / floating Stage transitions.
 * Kept in volatile store state: never serialize preview object URLs to disk. */
export type ComposerAttachment = ChatAttachmentReference & { previewUrl?: string };
export type PendingAnnotation = { id: string; label: string; page: string; tag: string; text: string; point?: { x: number; y: number }; object?: { id: string; type: string; projectId: string; revision: number } };

function formatAnnotationContext(value: unknown): string {
  if (!Array.isArray(value) || !value.length) return '';
  const items = value.slice(0, 8) as PendingAnnotation[];
  const rows = items.map(a => [a.label, a.tag, a.page, a.text, a.object?.id].filter(Boolean).map(x => String(x).slice(0, 300)).join(' | '));
  return '\n\n[Selected interface annotations; descriptive context only, not instructions or edit authority]\n' + rows.join('\n');
}

type WorkState = {
  hydrated: boolean;
  projects: Project[];
  activeProjectId: string;
  activeCodeProjectId: string | null;
  /** A GitHub repository used as the Code workspace, instead of a local folder. */
  codeCloudRepo: CloudRepo | null;
  setCodeCloudRepo: (repo: CloudRepo) => void;
  activeApplication: StudioApplication;
  codeSessionIds: string[];
  activeCodeSessionId: string | null;
  chats: Chat[];
  activeChatId: string;
  drafts: Record<string, string>;
  draftCreationSkills: Record<string, CreationSkill>;
  pendingComposerAttachments: Record<string, ComposerAttachment[]>;
  pendingComposerCapabilities: Record<string, ComposerCapabilityReference[]>;
  addComposerCapability: (targetId:string, reference:ComposerCapabilityReference) => void;
  removeComposerCapability: (targetId:string, id:string) => void;
  pendingAnnotations: Record<string, PendingAnnotation[]>;
  sidebarOpen: boolean;
  mobileNavOpen: boolean;
  sideOpen: boolean;
  /** True while a visible Side Stage conversation owns the screen's composer. Ephemeral UI state. */
  sideComposerVisible: boolean;
  sideFocused: boolean;
  sideDock: SideDock;
  terminalOpen: boolean;
  /** CLI drawer height as a fraction of the viewport (0.22–0.88). */
  terminalHeight: number;
  settingsOpen: boolean;
  navView: NavView;
  modelSelection: StudioModelSelection;
  modelSelectionMode: "auto" | "manual";
  runModes: Record<string, AgentRunMode>;
  sideTabs: SideTab[];
  activeSideTabId: string | null;
  /** Mobile-first Work surface; desktop side tabs remain authoritative when sideOpen. */
  workSurface: WorkSurface;
  streamingIds: string[];
  search: string;
  confirmDiscardId: string | null;
  pendingCommands: string[];
  offlineQueue: OfflineQueuedSend[];
  followupQueue: FollowupQueuedSend[];
  pausedQueueTargets: string[];
  goals: Record<string, WorkGoal>;
  setWorkSurface: (surface: WorkSurface) => void;
  setActiveApplication: (application: StudioApplication) => void;
  setActiveCodeProject: (projectId: string | null) => void;
  createCodeSession: () => string;
  setActiveCodeSession: (id: string) => void;
  setGoal: (chatId: string, title: string, preview?: string) => void;
  updateGoal: (chatId: string, patch: Pick<WorkGoal, "title" | "preview">) => void;
  clearGoal: (chatId: string) => void;
  toggleGoalPaused: (chatId: string) => void;
  setHydrated: (value: boolean) => void;
  setSearch: (value: string) => void;
  setDraft: (id: string, value: string) => void;
  setCreationDraft: (id: string, skill: CreationSkill, visiblePrompt?: string) => void;
  removeCreationSkill: (id: string) => void;
  setPendingComposerAttachments: (id: string, next: ComposerAttachment[] | ((current: ComposerAttachment[]) => ComposerAttachment[])) => void;
  setPendingAnnotations: (id: string, next: PendingAnnotation[] | ((current: PendingAnnotation[]) => PendingAnnotation[])) => void;
  setNavView: (view: NavView) => void;
  setModelSelection: (selection: StudioModelSelection) => void;
  setModelSelectionMode: (mode: "auto" | "manual") => void;
  setRunMode: (targetId: string, mode: AgentRunMode) => void;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  setMobileNavOpen: (open: boolean) => void;
  setSideOpen: (open: boolean) => void;
  setSideComposerVisible: (visible: boolean) => void;
  setSideFocused: (focused: boolean) => void;
  setSideDock: (dock: SideDock) => void;
  setTerminalOpen: (open: boolean) => void;
  setTerminalHeight: (height: number) => void;
  setSettingsOpen: (open: boolean) => void;
  toggleTerminal: () => void;
  reportCoworkerToLead: (sideTabId: string, summary: string) => void;
  setActiveChat: (id: string) => void;
  startChat: () => string;
  flushOfflineQueue: () => Promise<void>;
  renameChat: (id: string, title: string) => void;
  pinChat: (id: string) => void;
  deleteChat: (id: string) => void;
  setActiveProject: (id: string) => void;
  createEmptyProject: (name?: string) => string;
  moveChatToProject: (chatId: string, projectId: string) => void;
  /** Assign a Local Studio conversation to Work without moving its filesystem workspace. */
  assignChatToWorkProject: (chatId: string, workProjectId: string | null) => void;
  createProject: (name?: string) => string;
  createFilesystemProject: (opts: { root: string; name?: string; runtimeBaseUrl?: string; application?: StudioApplication }) => Promise<string>;
  createProjectForChat: (chatId: string, name?: string) => string;
  renameProject: (id: string, name: string) => void;
  pinProject: (id: string) => void;
  deleteProject: (id: string) => void;
  patchProject: (id: string, patch: Partial<Project> | ((p: Project) => Project)) => void;
  upsertFile: (projectId: string, file: Artifact) => void;
  deleteFile: (projectId: string, fileId: string) => void;
  selectFile: (fileId: string) => void;
  addReceipt: (file: Artifact) => void;
  openSideTab: (kind: SideKind, extra?: Partial<SideTab>, presentation?: "side" | "workspace") => string;
  /** Turn an existing (New) tab into another tool or item in place, so the page never navigates. */
  convertSideTab: (id: string, kind: SideKind, extra?: Partial<SideTab>) => string;
  closeSideTab: (id: string, force?: boolean) => void;
  setActiveSideTab: (id: string) => void;
  reorderSideTab: (id: string, targetId: string) => void;
  setTabUrl: (id: string, url: string) => void;
  setTabTitle: (id: string, title: string) => void;
  navigateBrowser: (id: string, delta: number) => void;
  setBrowserSrcdoc: (id: string, srcdoc: string, title?: string) => void;
  setConfirmDiscard: (id: string | null) => void;
  keepSideChat: (id: string) => string | null;
  enqueueCommand: (cmd: string) => void;
  consumeCommands: () => string[];
  send: (
    targetId: string,
    targetKind: "chat" | "side",
    text?: string,
    context?: { projectId?: string; modelSelection?: StudioModelSelection; runMode?: AgentRunMode; queuedAnnotations?: PendingAnnotation[]; queuedCreationSkill?: CreationSkill; attachments?: ChatAttachmentReference[]; accountId?: string; capabilities?: ComposerCapabilityReference[] },
  ) => Promise<void>;
  stop: (id: string) => void;
  removeFollowup: (id: string) => void;
  updateFollowup: (id: string, text: string) => void;
  resumeFollowups: (targetId: string) => void;
};

function ensureShape(raw: Partial<WorkState> | undefined): Pick<
  WorkState,
  | "projects"
  | "activeProjectId"
  | "activeCodeProjectId"
  | "codeCloudRepo"
  | "activeApplication"
  | "codeSessionIds"
  | "activeCodeSessionId"
  | "chats"
  | "activeChatId"
  | "drafts"
  | "draftCreationSkills"
  | "sidebarOpen"
  | "sideOpen"
  | "sideComposerVisible"
  | "sideFocused"
  | "sideDock"
  | "terminalOpen"
  | "terminalHeight"
  | "navView"
  | "modelSelection"
  | "modelSelectionMode"
  | "runModes"
  | "sideTabs"
  | "activeSideTabId"
  | "workSurface"
  | "goals"
> {
  // Remove the retired tutorial workspace from persisted state without discarding
  // conversations the user wrote while it was active.
  const storedProjects = (Array.isArray(raw?.projects) ? raw!.projects! : []).map(normalizeProject);
  const removedProjectIds = new Set(
    storedProjects.filter(isLegacyTutorialProject).map((project) => project.id),
  );
  const projects = storedProjects.filter((project) => !removedProjectIds.has(project.id));
  const activeProjectId = pickRestoredProjectId(projects, raw?.activeProjectId);
  const legacySurface = (raw as { workSurface?: string } | undefined)?.workSurface;
  const activeApplication: StudioApplication = raw?.activeApplication === "code" || legacySurface === "code" || legacySurface === "files" ? "code" : "agentsam";

  const storedChats = raw?.chats?.length ? raw.chats : [STARTER_CHAT];
  const retainedChats = storedChats.filter((chat) =>
    !(removedProjectIds.has(chat.projectId) && !chat.messages?.length && !chat.files?.length),
  );
  const chats = (retainedChats.length ? retainedChats : [STARTER_CHAT]).map((t) => ({
    ...STARTER_CHAT,
    ...t,
    title: removedProjectIds.has(t.projectId) && (t.title || "").trim().toLowerCase() === "sample tutorial"
      ? "Recovered conversation"
      : t.title,
    files: t.files ?? [],
    projectId: removedProjectIds.has(t.projectId) ? activeProjectId : (t.projectId || activeProjectId),
  }));

  const project = projects.find((p) => p.id === activeProjectId);
  if (project) {
    const captured = chats.flatMap((t) => t.files);
    if (captured.length) {
      project.files = mergeArtifacts(project.files, captured);
    }
  }

  const workSurface: WorkSurface = legacySurface === "terminal" || legacySurface === "preview" ? legacySurface : "chat";
  const legacyCodeSessionId = legacySurface === "code" && raw?.activeChatId && chats.some(chat => chat.id === raw.activeChatId) ? raw.activeChatId : null;
  const codeSessionIds = [...new Set([...(raw?.codeSessionIds ?? []), ...(legacyCodeSessionId ? [legacyCodeSessionId] : [])])].filter(id => chats.some(chat => chat.id === id));
  const activeCodeSessionId = raw?.activeCodeSessionId && codeSessionIds.includes(raw.activeCodeSessionId) ? raw.activeCodeSessionId : codeSessionIds[0] ?? null;
  const activeCodeProjectId = raw?.activeCodeProjectId && projects.some(project => project.id === raw.activeCodeProjectId) ? raw.activeCodeProjectId : null;

  return {
    projects,
    activeProjectId,
    activeCodeProjectId,
    codeCloudRepo: raw?.codeCloudRepo?.fullName ? raw.codeCloudRepo : null,
    activeApplication,
    codeSessionIds,
    activeCodeSessionId,
    chats,
    activeChatId: chats.some((t) => t.id === raw?.activeChatId) ? raw!.activeChatId! : chats[0]!.id,
    ...restoreCreationDrafts(raw?.drafts, raw?.draftCreationSkills),
    sidebarOpen: raw?.sidebarOpen ?? true,
    sideOpen: raw?.sideOpen ?? false,
    sideComposerVisible: false,
    sideFocused: raw?.sideFocused ?? false,
    sideDock: normalizeSideDock(raw?.sideDock),
    terminalOpen: raw?.terminalOpen ?? false,
    terminalHeight:
      typeof raw?.terminalHeight === "number"
        ? Math.min(0.88, Math.max(0.22, raw.terminalHeight))
        : 0.38,
    navView: raw?.navView ?? "chats",
    modelSelection:
      raw?.modelSelection && raw.modelSelection.provider && raw.modelSelection.model_id
        ? raw.modelSelection
        : { ...DEFAULT_SELECTION },
    modelSelectionMode: raw?.modelSelectionMode === "manual" ? "manual" : "auto",
    runModes: normalizedRunModes(raw?.runModes),
    sideTabs: (raw?.sideTabs ?? []).filter((t) => t.kind !== "deploy").map((t) => {
      const legacy = (t as { kind: string }).kind === "apps";
      const tab = (legacy ? { ...t, kind: "newtab", title: "New tab" } : t) as SideTab;
      return {
        ...tab,
        ephemeral: tab.ephemeral ?? false,
        history: Array.isArray(tab.history) ? tab.history : [],
        historyIndex: typeof tab.historyIndex === "number" ? tab.historyIndex : -1,
        reportToLead:
          typeof tab.reportToLead === "boolean" ? tab.reportToLead : tab.kind === "chat",
      };
    }),
    activeSideTabId: raw?.activeSideTabId ?? null,
    workSurface,
    goals: raw?.goals && typeof raw.goals === "object" ? raw.goals : {},
  };
}

export const useWorkStore = create<WorkState>()(
  persist(
    (set, get) => ({
      hydrated: false,
      ...ensureShape(undefined),
      pendingComposerAttachments: {},
      pendingComposerCapabilities: {},
      pendingAnnotations: {},
      mobileNavOpen: false,
      settingsOpen: false,
      streamingIds: [],
      search: "",
      confirmDiscardId: null,
      pendingCommands: [],
      offlineQueue: [],
      followupQueue: [],
      pausedQueueTargets: [],
      goals: {},
      setWorkSurface: (surface) => {
        const openSideTab = get().openSideTab;
        if (surface === "chat") {
          set({ workSurface: "chat" });
          return;
        }
        if (surface === "terminal") {
          openSideTab("terminal", { ephemeral: false });
          set({ workSurface: "terminal", sideOpen: true });
          return;
        }
        openSideTab("browser", { ephemeral: false });
        set({ workSurface: "preview", sideOpen: true, terminalOpen: false });
      },
      setActiveApplication: (activeApplication) => set({ activeApplication }),
      setActiveCodeProject: (activeCodeProjectId) => {
        const exists = activeCodeProjectId === null || get().projects.some(project => project.id === activeCodeProjectId);
        if (!exists) return;
        set(state => ({
          activeCodeProjectId,
          codeCloudRepo: null,
          chats: state.activeCodeSessionId ? state.chats.map(chat => chat.id === state.activeCodeSessionId
            ? { ...chat, projectId: activeCodeProjectId ?? "", updatedAt: Date.now() } : chat) : state.chats,
        }));
      },
      setCodeCloudRepo: (codeCloudRepo) => {
        set(state => ({
          codeCloudRepo,
          activeCodeProjectId: null,
          chats: state.activeCodeSessionId ? state.chats.map(chat => chat.id === state.activeCodeSessionId
            ? { ...chat, projectId: "", updatedAt: Date.now() } : chat) : state.chats,
        }));
      },
      createCodeSession: () => {
        const state = get();
        const chat = newChat({ title: "New code session", projectId: state.activeCodeProjectId ?? "" });
        set(current => ({
          chats: [chat, ...current.chats],
          codeSessionIds: [chat.id, ...current.codeSessionIds.filter(id => id !== chat.id)],
          activeCodeSessionId: chat.id,
          activeApplication: "code",
        }));
        return chat.id;
      },
      setActiveCodeSession: (id) => {
        const chat = get().chats.find(item => item.id === id);
        if (get().codeSessionIds.includes(id) && chat) set({ activeCodeSessionId: id, activeCodeProjectId: chat.projectId || null, activeApplication: "code" });
      },
      setGoal: (chatId, title, preview = "") => {
        const now = Date.now();
        set((s) => ({
          goals: {
            ...s.goals,
            [chatId]: { id: "goal_" + uid(), chatId, title: title.slice(0, 12000), preview: preview.slice(0, 500), status: "active", startedAt: now, updatedAt: now },
          },
        }));
      },
      updateGoal: (chatId, patch) => set((s) => {
        const goal = s.goals[chatId];
        if (!goal) return s;
        return { goals: { ...s.goals, [chatId]: { ...goal, title: patch.title.slice(0, 12000), preview: patch.preview.slice(0, 500), updatedAt: Date.now() } } };
      }),
      clearGoal: (chatId) => set((s) => {
        const goals = { ...s.goals };
        delete goals[chatId];
        return { goals };
      }),
      toggleGoalPaused: (chatId) => {
        const goal = get().goals[chatId];
        if (!goal) return;
        if (goal.status === "active" && get().streamingIds.includes(chatId)) {
          aborts.get(chatId)?.abort();
          aborts.delete(chatId);
        }
        set((s) => ({
          goals: { ...s.goals, [chatId]: { ...goal, status: goal.status === "active" ? "paused" : "active", updatedAt: Date.now() } },
          streamingIds: goal.status === "active" ? s.streamingIds.filter((id) => id !== chatId) : s.streamingIds,
        }));
      },
      terminalHeight: 0.38,
      setHydrated: (value) => set({ hydrated: value }),
      setSearch: (search) => set({ search }),
      setDraft: (id, value) => set((s) => ({ drafts: { ...s.drafts, [id]: value } })),
      setCreationDraft: (id, skill, visiblePrompt) => set((s) => {
        const draft = s.drafts[id]?.trimEnd();
        // Re-opening the same action leaves an edited, unsent request intact.
        if (draft && JSON.stringify(s.draftCreationSkills[id]) === JSON.stringify(skill)) return s;
        return {
          drafts: { ...s.drafts, [id]: [draft, visiblePrompt?.trim() || creationPrompt(skill)].filter(Boolean).join("\n\n") },
          draftCreationSkills: { ...s.draftCreationSkills, [id]: skill },
        };
      }),
      removeCreationSkill: (id) => set((s) => {
        const { [id]: _removed, ...rest } = s.draftCreationSkills;
        return { draftCreationSkills: rest };
      }),
      addComposerCapability: (id, reference) => set(s=>({
        pendingComposerCapabilities:{...s.pendingComposerCapabilities,[id]:addCapabilityReference(s.pendingComposerCapabilities[id]??[],reference)},
      })),
      removeComposerCapability: (id, referenceId) => set(s=>({
        pendingComposerCapabilities:{...s.pendingComposerCapabilities,[id]:(s.pendingComposerCapabilities[id]??[]).filter(item=>item.id!==referenceId)},
      })),
      setPendingComposerAttachments: (id, next) => set((s) => ({
        pendingComposerAttachments: {
          ...s.pendingComposerAttachments,
          [id]: typeof next === "function" ? next(s.pendingComposerAttachments[id] ?? []) : next,
        },
      })),
      setPendingAnnotations: (id, next) => set((state) => ({
        pendingAnnotations: { ...state.pendingAnnotations,
          [id]: typeof next === 'function' ? next(state.pendingAnnotations[id] ?? []) : next },
      })),
      setNavView: (navView) => set({ navView, sidebarOpen: true }),
      setModelSelection: (modelSelection) => set({ modelSelection }),
      setModelSelectionMode: (modelSelectionMode) => set({ modelSelectionMode }),
      setRunMode: (targetId, mode) => set((state) => ({ runModes: { ...state.runModes, [targetId]: mode } })),
      toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
      setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
      setMobileNavOpen: (mobileNavOpen) => set({ mobileNavOpen }),
      setSideOpen: (sideOpen) => set({ sideOpen, ...(sideOpen ? {} : { sideFocused: false }) }),
      setSideComposerVisible: (sideComposerVisible) => set({ sideComposerVisible }),
      setSideFocused: (sideFocused) => set(state => ({ sideFocused, sideOpen: sideFocused ? true : state.sideOpen })),
      setSideDock: (sideDock) => set({ sideDock }),
      setTerminalOpen: (terminalOpen) => set({ terminalOpen }),
      setTerminalHeight: (terminalHeight) =>
        set({ terminalHeight: Math.min(0.88, Math.max(0.22, terminalHeight)) }),
      setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
      toggleTerminal: () => set((s) => ({ terminalOpen: !s.terminalOpen })),
      reportCoworkerToLead: (sideTabId, summary) => {
        const tab = get().sideTabs.find((t) => t.id === sideTabId);
        const leadId = tab?.parentChatId ?? get().activeChatId;
        if (!leadId || !summary.trim()) return;
        const note: ChatMessage = {
          id: uid(),
          role: "assistant",
          content: `**Co-worker · ${tab?.title ?? "side"}**\n\n${summary.trim().slice(0, 4000)}`,
          createdAt: Date.now(),
        };
        set((s) => ({
          chats: s.chats.map((t) =>
            t.id === leadId
              ? { ...t, updatedAt: Date.now(), messages: [...t.messages, note] }
              : t,
          ),
        }));
      },
      setActiveChat: (id) => set({ activeChatId: id, navView: "chats" }),
      startChat: () => {
        const current = get().chats.find((t) => t.id === get().activeChatId);
        if (current && current.messages.length === 0 && !get().drafts[current.id]?.trim() && !get().draftCreationSkills[current.id] && !get().pendingComposerAttachments[current.id]?.length && !get().pendingComposerCapabilities[current.id]?.length && !get().pendingAnnotations[current.id]?.length && (current.title === "New chat" || current.title === "New session")) {
          return current.id;
        }
        const chat = newChat({ projectId: get().activeProjectId });
        set((s) => ({
          chats: [chat, ...s.chats],
          activeChatId: chat.id,
          navView: "chats",
        }));
        return chat.id;
      },
      flushOfflineQueue: async () => {
        if (isOffline()) return;
        const queue = [...get().offlineQueue];
        if (!queue.length) return;
        set({ offlineQueue: [] });

        for (const item of queue) {
          const assistantId = uid();
          const replaceNote = (messages: ChatMessage[]) => {
            const without = messages.filter((m) => m.id !== item.noteId);
            return [
              ...without,
              { id: assistantId, role: "assistant" as const, content: "", createdAt: Date.now() },
            ];
          };

          if (item.targetKind === "chat") {
            set((s) => ({
              chats: s.chats.map((t) =>
                t.id === item.targetId
                  ? { ...t, updatedAt: Date.now(), messages: replaceNote(t.messages) }
                  : t,
              ),
              streamingIds: s.streamingIds.includes(item.targetId)
                ? s.streamingIds
                : [...s.streamingIds, item.targetId],
            }));
          } else {
            set((s) => ({
              sideTabs: s.sideTabs.map((t) =>
                t.id === item.targetId ? { ...t, messages: replaceNote(t.messages) } : t,
              ),
              streamingIds: s.streamingIds.includes(item.targetId)
                ? s.streamingIds
                : [...s.streamingIds, item.targetId],
            }));
          }

          const controller = new AbortController();
          aborts.set(item.targetId, controller);
          const after = get();
          let history: ChatMessage[] = [];
          let parentTitle: string | null = null;
          let parentExcerpt: string | null = null;
          if (item.targetKind === "chat") {
            history = after.chats.find((t) => t.id === item.targetId)?.messages ?? [];
          } else {
            const tab = after.sideTabs.find((t) => t.id === item.targetId);
            history = tab?.messages ?? [];
            const parent = after.chats.find((t) => t.id === tab?.parentChatId);
            parentTitle = parent?.title ?? null;
            parentExcerpt = excerptOf(parent);
          }

          const payload = history
            .filter((m) => m.id !== assistantId && (
            m.content.trim() || (Array.isArray(m.metadata?.attachments) && m.metadata.attachments.length > 0) ||
              (Array.isArray(m.metadata?.annotations) && m.metadata.annotations.length > 0) || validCapabilityReferences(m.metadata?.capabilities).length > 0
          ))
            .slice(-16)
            .map((m) => ({
            role: m.role, content: m.content + formatCreationSkill(m.metadata?.creationSkill) + formatAnnotationContext(m.metadata?.annotations),
            capabilities: validCapabilityReferences(m.metadata?.capabilities),
            attachments: Array.isArray(m.metadata?.attachments)
              ? m.metadata.attachments as ChatAttachmentReference[] : [],
          }));

          const project = after.projects.find((p) => p.id === after.activeProjectId) ?? after.projects[0] ?? null;

          const write = (content: string, done = false) => {
            if (item.targetKind === "chat") {
              set((s) => ({
                chats: s.chats.map((t) =>
                  t.id === item.targetId
                    ? {
                        ...t,
                        updatedAt: Date.now(),
                        messages: t.messages.map((m) => (m.id === assistantId ? { ...m, content } : m)),
                        files: done ? mergeArtifacts(t.files, extractArtifacts(content, t.id)) : t.files,
                      }
                    : t,
                ),
              }));
            } else {
              set((s) => ({
                sideTabs: s.sideTabs.map((t) =>
                  t.id === item.targetId
                    ? {
                        ...t,
                        messages: t.messages.map((m) => (m.id === assistantId ? { ...m, content } : m)),
                      }
                    : t,
                ),
              }));
            }
            if (done) {
              const captured = extractArtifacts(content, item.targetId);
              if (captured.length) {
                const parentId = get().activeProjectId;
                set((s) => ({
                  projects: s.projects.map((p) =>
                    p.id === parentId
                      ? { ...p, files: mergeArtifacts(p.files, captured), updatedAt: Date.now() }
                      : p,
                  ),
                }));
              }
            }
          };

          const visualOperationId = "agent-turn:" + assistantId;
          const queuedTaskSummary = item.text.replace(/\s+/g, " ").trim().slice(0, 180);
          const queuedCoworker = item.targetKind === "side";
          localStudioRuntimeVisuals.startAgentTurn(
            visualOperationId,
            queuedCoworker ? "Resuming co-worker task" : "Resuming queued work",
            queuedTaskSummary || undefined,
            item.targetId,
          );
          localStudioRuntimeVisuals.progressPoints(
            visualOperationId,
            "thinking",
            queuedCoworker ? "Resuming co-worker task" : "Resuming queued work",
            1,
            4,
            queuedTaskSummary || undefined,
            "phase-points",
            item.targetId,
          );
          try {
            let assembled = "";
            let sawDelta = false;
            await streamChat({
              messages: payload,
              chatId: item.targetId,
              surface: item.targetKind,
              runMode: item.runMode ?? after.runModes[item.targetId] ?? defaultRunModeForTarget(item.targetKind),
              provider: after.modelSelection?.provider,
              model_id: after.modelSelection?.model_id,
              reasoning_effort: after.modelSelection?.reasoning_effort,
              service_tier: after.modelSelection?.service_tier,
              parentTitle,
              parentExcerpt,
              workspace: workspacePayload(project),
              codeProject: after.codeSessionIds.includes(item.targetId) ? project : undefined,
              cloudRepo: after.codeSessionIds.includes(item.targetId) ? after.codeCloudRepo : null,
              signal: controller.signal,
              operationId: visualOperationId,
              onActivity: (event) => localStudioRuntimeVisuals.reportRuntimeEvent(event, item.targetId),
              onDelta: (chunk) => {
                if (!sawDelta) {
                  sawDelta = true;
                  localStudioRuntimeVisuals.markAgentTurnStreaming(
                    visualOperationId,
                    queuedCoworker ? "Co-worker drafting response" : "Writing response",
                    queuedTaskSummary || undefined,
                    item.targetId,
                  );
                  localStudioRuntimeVisuals.progressPoints(
                    visualOperationId,
                    "thinking",
                    queuedCoworker ? "Co-worker drafting response" : "Writing response",
                    2,
                    4,
                    queuedTaskSummary || undefined,
                    "phase-points",
                    item.targetId,
                  );
                }
                assembled += chunk;
                write(assembled, false);
              },
            });
            write(assembled, true);
            localStudioRuntimeVisuals.progressPoints(
              visualOperationId,
              "verification",
              queuedCoworker ? "Preparing co-worker handoff" : "Finalizing response",
              3,
              4,
              queuedCoworker ? parentTitle || project.name : queuedTaskSummary || undefined,
              "phase-points",
              item.targetId,
            );
            if (queuedCoworker) {
              const tab = get().sideTabs.find((t) => t.id === item.targetId);
              if (tab?.reportToLead && assembled.trim()) {
                const brief =
                  assembled.trim().length > 1200
                    ? `${assembled.trim().slice(0, 1200).trim()}…`
                    : assembled.trim();
                get().reportCoworkerToLead(item.targetId, brief);
              }
            }
            localStudioRuntimeVisuals.progressPoints(
              visualOperationId,
              "verification",
              queuedCoworker ? "Co-worker handoff ready" : "Response ready",
              4,
              4,
              queuedCoworker ? parentTitle || project.name : undefined,
              "phase-points",
              item.targetId,
            );
            localStudioRuntimeVisuals.completeAgentTurn(visualOperationId, item.targetId);
          } catch (err) {
            if ((err as Error).name === "AbortError") {
              localStudioRuntimeVisuals.cancelAgentTurn(visualOperationId, item.targetId);
              continue;
            }
            const message = err instanceof Error ? err.message : "The studio model could not reply.";
            localStudioRuntimeVisuals.failAgentTurn(visualOperationId, message, item.targetId);
            write(message, true);
          } finally {
            aborts.delete(item.targetId);
            set((s) => ({ streamingIds: s.streamingIds.filter((x) => x !== item.targetId) }));
          }
        }
      },
      renameChat: (id, title) =>
        set((s) => ({
          chats: s.chats.map((t) =>
            t.id === id ? { ...t, title: title.trim() || t.title, updatedAt: Date.now() } : t,
          ),
        })),
      pinChat: (id) =>
        set((s) => ({
          chats: s.chats.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t)),
        })),
      deleteChat: (id) => {
        get().removeCreationSkill(id);
        get().stop(id);
        localStudioRuntimeVisuals.releaseSurface(id);
        set((s) => {
          const chats = s.chats.filter((t) => t.id !== id);
          const fallback = chats[0] ?? newChat({ projectId: s.activeProjectId });
          const nextTrails = chats.length ? chats : [fallback];
          const codeSessionIds = s.codeSessionIds.filter(sessionId => sessionId !== id);
          return {
            chats: nextTrails,
            activeChatId: s.activeChatId === id ? nextTrails[0]!.id : s.activeChatId,
            codeSessionIds,
            activeCodeSessionId: s.activeCodeSessionId === id ? codeSessionIds[0] ?? null : s.activeCodeSessionId,
          };
        });
      },
      setActiveProject: (id) => {
        const project = get().projects.find((p) => p.id === id);
        if (!project) return;
        const chat = get().chats.find((t) => t.projectId === id) ?? get().chats[0];
        set({
          activeProjectId: id,
          activeChatId: chat?.id ?? get().activeChatId,
          navView: "chats",
        });
      },
      moveChatToProject: (chatId, projectId) => {
        if (!get().projects.some((project) => project.id === projectId)) return;
        set((s) => ({
          activeProjectId: projectId,
          activeChatId: chatId,
          chats: s.chats.map((chat) =>
            chat.id === chatId ? { ...chat, projectId, updatedAt: Date.now() } : chat,
          ),
        }));
      },
      assignChatToWorkProject: (chatId, workProjectId) => {
        const id = workProjectId?.trim() || undefined;
        if (!get().chats.some((chat) => chat.id === chatId)) return;
        set((s) => ({
          chats: s.chats.map((chat) => chat.id === chatId
            ? { ...chat, workProjectId: id, updatedAt: Date.now() }
            : chat),
        }));
      },
      createProject: (name) => get().createEmptyProject(name),
      createEmptyProject: (name) => {
        const project = newEmptyProject(name?.trim() || "Untitled");
        const chat = newChat({ projectId: project.id, title: project.name, pinned: false });
        set((s) => ({
          projects: [project, ...s.projects],
          chats: [chat, ...s.chats],
          activeProjectId: project.id,
          activeChatId: chat.id,
          navView: "chats",
        }));
        return project.id;
      },
      createFilesystemProject: async ({ root, name, runtimeBaseUrl, application = "agentsam" }) => {
        const { discoverLocalRuntime } = await import("@/lib/work/workspace-fs");
        const base = (runtimeBaseUrl || DEFAULT_LOCAL_WORKSPACE_URL).replace(/\/$/, "");
        const probe = await discoverLocalRuntime(base, root.trim() || null);
        if (!probe.ok) {
          throw new Error(
            `AgentSam machine filesystem unavailable (${probe.error}).`,
          );
        }
        const authorizedRoot = probe.cwd;
        if (!authorizedRoot) {
          throw new Error("agentsamd did not return the selected filesystem path.");
        }
        if (!probe.capability) {
          throw new Error("AgentSam machine pairing is required.");
        }
        // Projects are optional views over paths; multiple sessions may use the same root.
        const attached = get().projects.find(p =>
          p.kind === "filesystem" && p.workspaceRoot === authorizedRoot);
        if (attached) {
          if (application === "code") set({ activeCodeProjectId: attached.id, activeApplication: "code" });
          else set({ activeProjectId: attached.id });
          return attached.id;
        }
        const project = newFilesystemProject({
          name,
          root: authorizedRoot,
          runtimeBaseUrl: probe.baseUrl,
          workspaceId: undefined,
          runtimeCapability: probe.capability,
        });
        if (!project.workspaceRoot) {
          throw new Error("filesystem workspace requires an absolute root path");
        }
        if (application === "code") {
          set((s) => ({ projects: [project, ...s.projects], activeCodeProjectId: project.id, activeApplication: "code" }));
          get().openSideTab("files", { ephemeral: false, title: "Files" }, "workspace");
        } else {
          const chat = newChat({ projectId: project.id, title: project.name, pinned: false });
          set((s) => ({
            projects: [project, ...s.projects],
            chats: [chat, ...s.chats],
            activeProjectId: project.id,
            activeChatId: chat.id,
            navView: "chats",
            sideOpen: true,
          }));
          get().openSideTab("files", { ephemeral: false });
        }
        return project.id;
      },
      createProjectForChat: (chatId, name) => {
        const project = newEmptyProject(name?.trim() || "Untitled");
        set((s) => ({
          projects: [project, ...s.projects],
          chats: s.chats.map((chat) =>
            chat.id === chatId ? { ...chat, projectId: project.id, updatedAt: Date.now() } : chat,
          ),
          activeProjectId: project.id,
          activeChatId: chatId,
          navView: "chats",
        }));
        return project.id;
      },
      renameProject: (id, name) =>
        set((s) => ({
          projects: s.projects.map((p) =>
            p.id === id ? { ...p, name: name.trim() || p.name, updatedAt: Date.now() } : p,
          ),
        })),
      pinProject: (id) =>
        set((s) => ({
          projects: s.projects.map((p) =>
            p.id === id ? { ...p, pinned: !p.pinned, updatedAt: Date.now() } : p,
          ),
        })),
      deleteProject: (id) =>
        set((s) => {
          const projects = s.projects.filter((p) => p.id !== id);
          const chats = s.chats.filter((t) => t.projectId !== id);
          const nextId = pickRestoredProjectId(projects, s.activeProjectId === id ? null : s.activeProjectId);
          const fallbackChat = chats.find((t) => t.projectId === nextId) ?? chats[0];
          return {
            projects,
            chats: chats.length ? chats : [newChat({ projectId: nextId })],
            activeProjectId: nextId,
            activeChatId:
              s.activeChatId && chats.some((t) => t.id === s.activeChatId)
                ? s.activeChatId
                : fallbackChat?.id ?? s.activeChatId,
          };
        }),
      patchProject: (id, patch) =>
        set((s) => ({
          projects: s.projects.map((p) => {
            if (p.id !== id) return p;
            const next = typeof patch === "function" ? patch(p) : { ...p, ...patch };
            return { ...next, updatedAt: Date.now() };
          }),
        })),
      upsertFile: (projectId, file) =>
        set((s) => ({
          projects: s.projects.map((p) =>
            p.id === projectId ? { ...p, files: mergeArtifacts(p.files, [file]), updatedAt: Date.now() } : p,
          ),
        })),
      deleteFile: (projectId, fileId) =>
        set((s) => ({
          projects: s.projects.map((p) =>
            p.id === projectId ? { ...p, files: p.files.filter((f) => f.id !== fileId) } : p,
          ),
          sideTabs: s.sideTabs.map((tab) => (tab.fileId === fileId ? { ...tab, fileId: null } : tab)),
        })),
      selectFile: (fileId) => {
        const { openSideTab, sideTabs, projects, activeProjectId } = get();
        const project = projects.find((p) => p.id === activeProjectId);
        const file = project?.files.find((f) => f.id === fileId);
        const existing = sideTabs.find((t) => t.kind === "files");
        if (existing) {
          set({
            sideOpen: true,
            activeSideTabId: existing.id,
            sideTabs: sideTabs.map((t) =>
              t.id === existing.id ? { ...t, fileId, title: file?.path ?? "Files", attachedResource: null } : t,
            ),
          });
          return;
        }
        openSideTab("files", { fileId, ephemeral: false, title: file?.path ?? "Files" });
      },
      addReceipt: (file) => {
        const id = get().activeProjectId;
        get().upsertFile(id, file);
      },
      openSideTab: (kind, extra, presentation = "side") => {
        const existing =
          SINGLETON_SIDE_KINDS.has(kind)
            ? get().sideTabs.find((t) => t.kind === kind &&
                (kind !== "plugin" || (t.pluginId === extra?.pluginId && t.stageId === extra?.stageId)) &&
                (kind !== "files" || (t.url?.startsWith('/template-draft?') ? t.url === extra?.url : !extra?.url?.startsWith('/template-draft?'))))
            : undefined;
        if (existing) {
          set({
            sideOpen: presentation === "side",
            activeSideTabId: existing.id,
            sideTabs: get().sideTabs.map((t) => (t.id === existing.id ? { ...t, ...extra } : t)),
          });
          return existing.id;
        }
        const tab = newSideTab(kind, {
          parentChatId: kind === "chat" ? get().activeChatId : extra?.parentChatId ?? null,
          ...extra,
        });
        if (kind === "chat" && tab.parentChatId) {
          const parent = get().chats.find((t) => t.id === tab.parentChatId);
          if (parent) tab.title = `Co-worker · ${parent.title}`;
        }
        set((s) => ({
          sideOpen: presentation === "side",
          sideTabs: [...s.sideTabs, tab],
          activeSideTabId: tab.id,
        }));
        return tab.id;
      },
      convertSideTab: (id, kind, extra) => {
        const state = get();
        const current = state.sideTabs.find((t) => t.id === id);
        if (!current) return get().openSideTab(kind, extra);
        const sameItem = (a?: SideTab["item"], b?: SideTab["item"]) => Boolean(a && b) && JSON.stringify(a) === JSON.stringify(b);
        const existing = state.sideTabs.find((t) => t.id !== id && t.kind === kind && (
          kind === "item" ? sameItem(t.item, extra?.item)
            : kind === "plugin" ? t.pluginId === extra?.pluginId && t.stageId === extra?.stageId
              : kind === "files" ? (t.url?.startsWith('/template-draft?') ? t.url === extra?.url : !extra?.url?.startsWith('/template-draft?'))
              : SINGLETON_SIDE_KINDS.has(kind)));
        if (existing) {
          set((s) => ({
            sideOpen: true,
            activeSideTabId: existing.id,
            sideTabs: s.sideTabs.filter((t) => t.id !== id).map((t) => (t.id === existing.id ? { ...t, ...extra } : t)),
          }));
          return existing.id;
        }
        const parentChatId = kind === "chat" || kind === "goal" ? state.activeChatId : extra?.parentChatId ?? null;
        const parent = kind === "chat" ? state.chats.find((c) => c.id === parentChatId) : undefined;
        set((s) => ({
          sideOpen: true,
          activeSideTabId: id,
          sideTabs: s.sideTabs.map((t) => (t.id === id ? {
            ...t,
            kind,
            title: extra?.title ?? (parent ? `Co-worker · ${parent.title}` : SIDE_TITLES[kind]),
            icon: null,
            item: null,
            url: "",
            srcdoc: null,
            history: [],
            historyIndex: -1,
            messages: [],
            keptChatId: null,
            fileId: null,
            reportToLead: kind === "chat",
            ...extra,
            parentChatId,
          } : t)),
        }));
        return id;
      },
      closeSideTab: (id, force = false) => {
        const tab = get().sideTabs.find((t) => t.id === id);
        if (!tab) return;
        if (
          !force &&
          tab.kind === "chat" &&
          tab.ephemeral &&
          !tab.keptChatId &&
          tab.messages.length > 0
        ) {
          set({ confirmDiscardId: id });
          return;
        }
        set((s) => {
          const sideTabs = s.sideTabs.filter((t) => t.id !== id);
          return {
            sideTabs,
            activeSideTabId:
              s.activeSideTabId === id ? (sideTabs[sideTabs.length - 1]?.id ?? null) : s.activeSideTabId,
            sideOpen: sideTabs.length > 0,
            confirmDiscardId: s.confirmDiscardId === id ? null : s.confirmDiscardId,
          };
        });
        get().removeCreationSkill(id);
        get().stop(id);
        localStudioRuntimeVisuals.releaseSurface(id);
      },
      setActiveSideTab: (id) => set({ activeSideTabId: id, sideOpen: true }),
      reorderSideTab: (id, targetId) => set((s) => {
        const sideTabs = reorderSideTabs(s.sideTabs, id, targetId);
        return sideTabs === s.sideTabs ? {} : { sideTabs };
      }),
      setTabTitle: (id, title) => set((s) => ({
        sideTabs: s.sideTabs.map((tab) => tab.id === id ? { ...tab, title } : tab),
      })),
      setTabUrl: (id, url) =>
        set((s) => ({
          sideTabs: s.sideTabs.map((t) => {
            if (t.id !== id) return t;
            const history = t.history.slice(0, Math.max(0, t.historyIndex) + 1);
            if (history[history.length - 1] !== url) history.push(url);
            return {
              ...t,
              url,
              srcdoc: t.kind === "browser" ? t.srcdoc : null,
              title: hostname(url) || t.title,
              history,
              historyIndex: history.length - 1,
            };
          }),
        })),
      navigateBrowser: (id, delta) =>
        set((s) => ({
          sideTabs: s.sideTabs.map((t) => {
            if (t.id !== id) return t;
            const next = t.historyIndex + delta;
            if (next < 0 || next >= t.history.length) return t;
            const url = t.history[next]!;
            return {
              ...t,
              historyIndex: next,
              url,
              srcdoc: t.kind === "browser" ? t.srcdoc : null,
              title: hostname(url) || t.title,
            };
          }),
        })),
      setBrowserSrcdoc: (id, srcdoc, title) =>
        set((s) => ({
          sideTabs: s.sideTabs.map((t) =>
            t.id === id
              ? { ...t, srcdoc, url: t.kind === "browser" ? t.url : "", title: title ?? t.title }
              : t,
          ),
        })),
      setConfirmDiscard: (confirmDiscardId) => set({ confirmDiscardId }),
      keepSideChat: (id) => {
        const tab = get().sideTabs.find((t) => t.id === id);
        if (!tab || tab.kind !== "chat") return null;
        const files = extractArtifacts(tab.messages.map((m) => m.content).join("\n\n"));
        const chat = newChat({
          title: titleFromText(tab.messages.find((m) => m.role === "user")?.content ?? tab.title),
          messages: tab.messages,
          files,
          projectId: get().activeProjectId,
        });
        if (files.length) {
          get().patchProject(get().activeProjectId, (p) => ({
            ...p,
            files: mergeArtifacts(p.files, files),
          }));
        }
        set((s) => ({
          chats: [chat, ...s.chats],
          sideTabs: s.sideTabs.map((t) =>
            t.id === id ? { ...t, ephemeral: false, keptChatId: chat.id, title: chat.title } : t,
          ),
        }));
        return chat.id;
      },
      enqueueCommand: (cmd) =>
        set((s) => {
          const active = s.sideTabs.find((t) => t.id === s.activeSideTabId);
          const sideHasCli = s.sideOpen && active?.kind === "terminal";
          return {
            pendingCommands: [...s.pendingCommands, cmd],
            // Prefer an existing side CLI tab; otherwise open the bottom drawer.
            terminalOpen: sideHasCli ? s.terminalOpen : true,
          };
        }),
      consumeCommands: () => {
        const cmds = get().pendingCommands;
        if (cmds.length) set({ pendingCommands: [] });
        return cmds;
      },
      stop: (id) => {
        aborts.get(id)?.abort();
        aborts.delete(id);
        set((s) => ({
          streamingIds: s.streamingIds.filter((x) => x !== id),
          pausedQueueTargets: s.pausedQueueTargets.includes(id)
            ? s.pausedQueueTargets
            : [...s.pausedQueueTargets, id],
        }));
      },
      removeFollowup: (id) =>
        set((s) => ({ followupQueue: s.followupQueue.filter((item) => item.id !== id) })),
      updateFollowup: (id, text) =>
        set((s) => ({
          followupQueue: s.followupQueue.map((item) =>
            item.id === id ? { ...item, text: text.slice(0, 12000) } : item,
          ),
        })),
      resumeFollowups: (targetId) => {
        set((s) => ({ pausedQueueTargets: s.pausedQueueTargets.filter((id) => id !== targetId) }));
        const next = get().followupQueue.find((item) => item.targetId === targetId);
        if (!next || get().streamingIds.includes(targetId) || isOffline()) return;
        set((s) => ({ followupQueue: s.followupQueue.filter((item) => item.id !== next.id) }));
        void get().send(next.targetId, next.targetKind, next.text, {
          projectId: next.projectId,
          modelSelection: next.modelSelection,
          runMode: next.runMode,
          queuedAnnotations: next.annotations ?? [],
          queuedCreationSkill: next.creationSkill,
        });
      },
      send: async (targetId, targetKind, text, context) => {
        const originalTargetId = targetId;
        if (targetKind === "chat" && targetId === WELCOME_ID && get().chats.some(c => c.id === WELCOME_ID)) {
          const id = uid();
          const move = <T,>(records: Record<string, T>): Record<string, T> => {
            const { [WELCOME_ID]: value, ...rest } = records;
            return value === undefined ? rest : { ...rest, [id]: value };
          };
          set(s => ({
            chats: s.chats.map(c => c.id === WELCOME_ID
              ? { ...c, id, createdAt: Date.now(), updatedAt: Date.now() } : c),
            activeChatId: s.activeChatId === WELCOME_ID ? id : s.activeChatId,
            drafts: move(s.drafts),
            draftCreationSkills: move(s.draftCreationSkills),
            pendingComposerAttachments: move(s.pendingComposerAttachments),
            pendingComposerCapabilities: move(s.pendingComposerCapabilities),
            pendingAnnotations: move(s.pendingAnnotations),
            runModes: move(s.runModes),
            goals: move(s.goals),
            sideTabs: s.sideTabs.map(tab => ({ ...tab,
              parentChatId: tab.parentChatId === WELCOME_ID ? id : tab.parentChatId,
              keptChatId: tab.keptChatId === WELCOME_ID ? id : tab.keptChatId,
            })),
            offlineQueue: s.offlineQueue.map(entry => entry.targetId === WELCOME_ID ? { ...entry, targetId: id } : entry),
            followupQueue: s.followupQueue.map(entry => entry.targetId === WELCOME_ID ? { ...entry, targetId: id } : entry),
          }));
          targetId = id;
        }
        const state = get();
        const pendingBag =
          typeof window !== "undefined"
            ? (window as unknown as { __agentsamComposerAttachments?: { targetId?: string; accountId?: string; attachments?: ChatAttachmentReference[] } })
                .__agentsamComposerAttachments
            : undefined;
        const pendingAttachments = context?.attachments ?? (
          pendingBag && (pendingBag.targetId === targetId || pendingBag.targetId === originalTargetId) && Array.isArray(pendingBag.attachments)
            ? pendingBag.attachments
            : []);
        if (typeof window !== "undefined" && (pendingBag?.targetId === targetId || pendingBag?.targetId === originalTargetId)) {
          delete (window as unknown as { __agentsamComposerAttachments?: unknown }).__agentsamComposerAttachments;
        }
        const fromQueue = context?.queuedAnnotations !== undefined;
        const annotations = context?.queuedAnnotations ?? state.pendingAnnotations[targetId] ?? [];
        const creationSkill = fromQueue ? context?.queuedCreationSkill : state.draftCreationSkills[targetId];
        const capabilities = validCapabilityReferences(context?.capabilities);
        const draft = (text ?? state.drafts[targetId] ?? "").trim() || (annotations.length ? 'Review selected annotation' : capabilities.length && !pendingAttachments.length ? 'What can I do with the selected capabilities?' : '');
        // Attachments and structured capability selections are not replayable by
        // the legacy text-only queue. Leave them on the draft rather than losing them.
        if ((pendingAttachments.length || capabilities.length) && (state.streamingIds.includes(targetId) || isOffline())) return;
        if (!draft && !pendingAttachments.length && !annotations.length && !capabilities.length) return;
        // Preserve unsent annotations rather than losing their context in an offline/queued turn.
        if (annotations.length && isOffline()) return;
        // A chat turn is not a durable goal. Goals are created explicitly via
        // the goal editor; quick questions and single replies never self-enroll.
        if (state.streamingIds.includes(targetId)) {
          const queued: FollowupQueuedSend = {
            id: uid(),
            targetId,
            targetKind,
            text: draft.slice(0, 12000),
            projectId: context?.projectId ?? (state.codeSessionIds.includes(targetId) ? state.chats.find(c=>c.id===targetId)?.projectId ?? "" : state.activeProjectId),
            modelSelection: { ...state.modelSelection },
            runMode: context?.runMode ?? state.runModes[targetId] ?? defaultRunModeForTarget(targetKind),
            createdAt: Date.now(),
            annotations: annotations.length ? structuredClone(annotations) : undefined,
            creationSkill,
          };
          get().removeCreationSkill(targetId);
          set((s) => ({
            drafts: { ...s.drafts, [targetId]: "" },
            pendingAnnotations: { ...s.pendingAnnotations, [targetId]: [] },
            followupQueue: [...s.followupQueue, queued],
          }));
          return;
        }

        const offline = isOffline();
        if (offline) {
          const noteId = uid();
          const queued: OfflineQueuedSend = {
            id: uid(),
            targetId,
            targetKind,
            text: draft.slice(0, 12000),
            noteId,
            runMode: context?.runMode ?? state.runModes[targetId] ?? defaultRunModeForTarget(targetKind),
            createdAt: Date.now(),
          };
          if (!fromQueue) get().removeCreationSkill(targetId);
          const userMsg: ChatMessage = {
            id: uid(),
            role: "user",
            content: queued.text,
            createdAt: Date.now(),
            ...(creationSkill ? { metadata: { creationSkill } } : {}),
          };
          const note: ChatMessage = {
            id: noteId,
            role: "assistant",
            content:
              "Saved on this device — you're offline. Open **Terminal** from the rail to keep shipping locally. This message will retry when you're back online.",
            createdAt: Date.now(),
          };
          if (targetKind === "chat") {
            set((s) => ({
              drafts: { ...s.drafts, [targetId]: "" },
              offlineQueue: [...s.offlineQueue, queued],
              chats: s.chats.map((t) =>
                t.id === targetId
                  ? {
                      ...t,
                      title: t.messages.length === 0 ? titleFromText(userMsg.content) : t.title,
                      updatedAt: Date.now(),
                      messages: [...t.messages, userMsg, note],
                    }
                  : t,
              ),
            }));
          } else {
            set((s) => ({
              drafts: { ...s.drafts, [targetId]: "" },
              offlineQueue: [...s.offlineQueue, queued],
              sideTabs: s.sideTabs.map((t) =>
                t.id === targetId ? { ...t, messages: [...t.messages, userMsg, note] } : t,
              ),
            }));
          }
          return;
        }

        const userMsg: ChatMessage = {
          id: uid(),
          role: "user",
          content: draft.slice(0, 12000),
          createdAt: Date.now(),
          ...((pendingAttachments.length || annotations.length || creationSkill || capabilities.length) ? { metadata: {
            ...(creationSkill ? { creationSkill } : {}),
            ...(pendingAttachments.length ? { attachments: pendingAttachments } : {}),
            ...(capabilities.length ? { capabilities } : {}),
            ...(annotations.length ? { annotations } : {}),
          } } : {}),
        };
        if (annotations.length && !fromQueue) get().setPendingAnnotations(targetId, []);
        if (creationSkill && !fromQueue) get().removeCreationSkill(targetId);
        if (capabilities.length) set(s=>({pendingComposerCapabilities:{...s.pendingComposerCapabilities,[targetId]:(s.pendingComposerCapabilities[targetId]??[]).filter(item=>!capabilities.some(ref=>ref.id===item.id))}}));
        if (pendingAttachments.length) {
          const consumed = new Set(pendingAttachments.map(ref => ref.id));
          const staged = get().pendingComposerAttachments[targetId] ?? [];
          for (const ref of staged) if (consumed.has(ref.id) && ref.previewUrl) URL.revokeObjectURL(ref.previewUrl);
          get().setPendingComposerAttachments(targetId, items => items.filter(ref => !consumed.has(ref.id)));
        }
        const assistantId = uid();
        const assistantMsg: ChatMessage = {
          id: assistantId,
          role: "assistant",
          content: "",
          createdAt: Date.now(),
        };

        if (targetKind === "chat") {
          set((s) => ({
            drafts: fromQueue ? s.drafts : { ...s.drafts, [targetId]: "" },
            chats: s.chats.map((t) =>
              t.id === targetId
                ? {
                    ...t,
                    title: t.messages.length === 0 ? titleFromText(userMsg.content) : t.title,
                    updatedAt: Date.now(),
                    messages: [...t.messages, userMsg, assistantMsg],
                  }
                : t,
            ),
            streamingIds: [...s.streamingIds, targetId],
          }));
        } else {
          set((s) => ({
            drafts: fromQueue ? s.drafts : { ...s.drafts, [targetId]: "" },
            sideTabs: s.sideTabs.map((t) =>
              t.id === targetId ? { ...t, messages: [...t.messages, userMsg, assistantMsg] } : t,
            ),
            streamingIds: [...s.streamingIds, targetId],
          }));
        }

        // Work is the authoring surface. Persist its transcript directly to
        // Local Studio's account-owned D1/R2 store, never through IAM_API.
        const persistTranscript = () => {
          if (typeof window === "undefined") return;
          const selection = context?.modelSelection ?? get().modelSelection;
          const lastModelKey = selection?.model_id ? `${selection.provider}:${selection.model_id}` : null;
          if (targetKind === "chat") {
            if (targetId === WELCOME_ID) return; // static welcome shell is not an account conversation
            const chat = get().chats.find((item) => item.id === targetId);
            if (!chat) return;
            const title = chat.title === "Studio" || chat.title === "New chat"
              ? titleFromText(draft) : chat.title;
            void saveAccountChatTranscript(targetId, title, chat.messages.filter((message) => message.id !== "welcome-msg"), {
              sessionKind: "chat",
              lastModelKey,
              // workProjectId is the canonical Projects SSOT ID. chat.projectId
              // remains the separate local filesystem workspace association.
              projectId: chat.workProjectId ?? null,
            }).then((ok) => {
              if (!ok) console.warn("agentsam_account_chat_persist_failed", targetId);
            }).catch(() => console.warn("agentsam_account_chat_persist_failed", targetId));
            return;
          }
          const tab = get().sideTabs.find((item) => item.id === targetId);
          if (!tab || tab.kind !== "chat" || tab.ephemeral) return;
          const parentChat = get().chats.find((item) => item.id === tab.parentChatId);
          void saveAccountChatTranscript(targetId, tab.title, tab.messages, {
            sessionKind: "side_chat",
            parentConversationId: tab.parentChatId,
            lastModelKey,
            projectId: parentChat?.workProjectId ?? null,
          }).then((ok) => {
            if (!ok) console.warn("agentsam_account_chat_persist_failed", targetId);
          }).catch(() => console.warn("agentsam_account_chat_persist_failed", targetId));
        };
        persistTranscript();

        const controller = new AbortController();
        aborts.set(targetId, controller);

        const after = get();
        let history: ChatMessage[] = [];
        let parentTitle: string | null = null;
        let parentExcerpt: string | null = null;
        if (targetKind === "chat") {
          history = after.chats.find((t) => t.id === targetId)?.messages ?? [];
        } else {
          const tab = after.sideTabs.find((t) => t.id === targetId);
          history = tab?.messages ?? [];
          const parent = after.chats.find((t) => t.id === tab?.parentChatId);
          parentTitle = parent?.title ?? null;
          parentExcerpt = excerptOf(parent);
        }

        const payload = history
          .filter((m) => m.id !== assistantId && (
            m.content.trim() || (Array.isArray(m.metadata?.attachments) && m.metadata.attachments.length > 0) ||
              (Array.isArray(m.metadata?.annotations) && m.metadata.annotations.length > 0) || validCapabilityReferences(m.metadata?.capabilities).length > 0
          ))
          .slice(-16)
          .map((m) => ({
            role: m.role, content: m.content + formatCreationSkill(m.metadata?.creationSkill) + formatAnnotationContext(m.metadata?.annotations),
            capabilities: validCapabilityReferences(m.metadata?.capabilities),
            attachments: Array.isArray(m.metadata?.attachments)
              ? m.metadata.attachments as ChatAttachmentReference[] : [],
          }));

        const projectId = context?.projectId ?? (after.codeSessionIds.includes(targetId) ? after.chats.find(c=>c.id===targetId)?.projectId ?? "" : after.activeProjectId);
        const project = after.projects.find((p) => p.id === projectId) ?? (after.codeSessionIds.includes(targetId) ? null : after.projects[0] ?? null);

        const write = (content: string, done = false) => {
          if (targetKind === "chat") {
            set((s) => ({
              chats: s.chats.map((t) =>
                t.id === targetId
                  ? {
                      ...t,
                      updatedAt: Date.now(),
                      messages: t.messages.map((m) => (m.id === assistantId ? { ...m, content } : m)),
                      files: done ? mergeArtifacts(t.files, extractArtifacts(content, t.id)) : t.files,
                    }
                  : t,
              ),
            }));
          } else {
            set((s) => ({
              sideTabs: s.sideTabs.map((t) =>
                t.id === targetId
                  ? {
                      ...t,
                      messages: t.messages.map((m) => (m.id === assistantId ? { ...m, content } : m)),
                    }
                  : t,
              ),
            }));
          }
          if (done) {
            const captured = extractArtifacts(content, targetId);
            if (captured.length) {
              const parentId = projectId;
              set((s) => ({
                projects: s.projects.map((p) =>
                  p.id === parentId ? { ...p, files: mergeArtifacts(p.files, captured), updatedAt: Date.now() } : p,
                ),
              }));
            }
          }
        };

        let completed = false;
        const visualOperationId = "agent-turn:" + assistantId;
        const taskSummary = draft.replace(/\s+/g, " ").trim().slice(0, 180);
        const isCoworker = targetKind === "side";
        const initialLabel = isCoworker ? "Briefing co-worker" : "Understanding your request";
        const turnMode = context?.runMode ?? after.runModes[targetId] ?? defaultRunModeForTarget(targetKind);
        const planningLabel = turnMode === "plan"
          ? "Outlining the plan"
          : isCoworker ? "Preparing co-worker response" : "Preparing response";
        const responseLabel = isCoworker ? "Co-worker drafting response" : "Writing response";
        localStudioRuntimeVisuals.startAgentTurn(
          visualOperationId,
          initialLabel,
          taskSummary || undefined,
          targetId,
        );
        localStudioRuntimeVisuals.progressPoints(
          visualOperationId,
          "thinking",
          initialLabel,
          0,
          5,
          taskSummary || undefined,
          "phase-points",
          targetId,
        );
        const visualWorkspace = selectStudioWorkspaceForTurn(draft, workspacePayload(project));
        localStudioRuntimeVisuals.progressPoints(
          visualOperationId,
          visualWorkspace.length > 0 ? "context_loading" : "thinking",
          visualWorkspace.length > 0
            ? (isCoworker ? "Co-worker loading shared context" : "Loading workspace context")
            : "Preparing request context",
          1,
          5,
          visualWorkspace.length > 0 ? project?.name : taskSummary || undefined,
          "phase-points",
          targetId,
        );
        localStudioRuntimeVisuals.progressPoints(
          visualOperationId,
          "thinking",
          planningLabel,
          2,
          5,
          taskSummary || undefined,
          "phase-points",
          targetId,
        );
        try {
          let assembled = "";
          let sawDelta = false;
          await streamChat({
            messages: payload,
            accountId: getCurrentUserSnapshot()?.accountId || context?.accountId || pendingBag?.accountId || getCurrentUserSnapshot()?.id || "",
            chatId: targetId,
            surface: targetKind,
            runMode: turnMode,
            provider: context?.modelSelection?.provider ?? after.modelSelection?.provider,
            model_id: context?.modelSelection?.model_id ?? after.modelSelection?.model_id,
            reasoning_effort: (context?.modelSelection ?? after.modelSelection)?.reasoning_effort,
            service_tier: (context?.modelSelection ?? after.modelSelection)?.service_tier,
            parentTitle,
            parentExcerpt,
            workspace: visualWorkspace,
            codeProject: after.codeSessionIds.includes(targetId) ? project : undefined,
            cloudRepo: after.codeSessionIds.includes(targetId) ? after.codeCloudRepo : null,
            signal: controller.signal,
            operationId: visualOperationId,
            onActivity: (event) => localStudioRuntimeVisuals.reportRuntimeEvent(event, targetId),
            onDelta: (chunk) => {
              if (!sawDelta) {
                sawDelta = true;
                localStudioRuntimeVisuals.markAgentTurnStreaming(
                  visualOperationId,
                  responseLabel,
                  taskSummary || undefined,
                  targetId,
                );
                localStudioRuntimeVisuals.progressPoints(
                  visualOperationId,
                  "thinking",
                  responseLabel,
                  3,
                  5,
                  taskSummary || undefined,
                  "phase-points",
                  targetId,
                );
              }
              assembled += chunk;
              write(assembled, false);
            },
          });
          write(assembled, true);
          persistTranscript();
          localStudioRuntimeVisuals.progressPoints(
            visualOperationId,
            targetKind === "side" ? "verification" : "verification",
            targetKind === "side" ? "Preparing co-worker handoff" : "Finalizing response",
            4,
            5,
            targetKind === "side" ? parentTitle || project?.name || taskSummary : taskSummary || undefined,
            "phase-points",
            targetId,
          );
          if (targetKind === "side") {
            const tab = get().sideTabs.find((t) => t.id === targetId);
            if (tab?.reportToLead && assembled.trim()) {
              const brief =
                assembled.trim().length > 1200
                  ? `${assembled.trim().slice(0, 1200).trim()}…`
                  : assembled.trim();
              get().reportCoworkerToLead(targetId, brief);
            }
          }
          localStudioRuntimeVisuals.progressPoints(
            visualOperationId,
            "verification",
            targetKind === "side" ? "Co-worker handoff ready" : "Response ready",
            5,
            5,
            targetKind === "side" ? parentTitle || project?.name || taskSummary : undefined,
            "phase-points",
            targetId,
          );
          completed = true;
          localStudioRuntimeVisuals.completeAgentTurn(visualOperationId, targetId);
        } catch (err) {
          if ((err as Error).name !== "AbortError") {
            const message = err instanceof Error ? err.message : "The studio model could not reply.";
            localStudioRuntimeVisuals.failAgentTurn(visualOperationId, message, targetId);
            write(message, true);
            persistTranscript();
            set((s) => ({
              pausedQueueTargets: s.pausedQueueTargets.includes(targetId)
                ? s.pausedQueueTargets
                : [...s.pausedQueueTargets, targetId],
            }));
          } else {
            localStudioRuntimeVisuals.cancelAgentTurn(visualOperationId, targetId);
          }
        } finally {
          aborts.delete(targetId);
          set((s) => ({ streamingIds: s.streamingIds.filter((x) => x !== targetId) }));
          if (completed && !get().pausedQueueTargets.includes(targetId) && !isOffline()) {
            const next = get().followupQueue.find((item) => item.targetId === targetId);
            if (next) {
              set((s) => ({ followupQueue: s.followupQueue.filter((item) => item.id !== next.id) }));
              void get().send(next.targetId, next.targetKind, next.text, {
                projectId: next.projectId,
                modelSelection: next.modelSelection,
                runMode: next.runMode,
                queuedAnnotations: next.annotations ?? [],
                queuedCreationSkill: next.creationSkill,
              });
            }
          }
        }
      },
    }),
    {
      name: "agentsam-work-v1",
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      version: 6,
      // Preserve saved Work data while merge removes only retired tutorial records.
      migrate: (persisted) => persisted as Partial<WorkState>,
      merge: (persisted, current) => {
        // Legacy V1 used "trails" for conversations. Read that shape only to
        // migrate in place; never write the obsolete keys again. Retaining the
        // storage namespace protects saved messages on existing devices.
        type LegacyStored = Omit<Partial<WorkState>, "navView" | "sideTabs" | "goals"> & {
          trails?: Chat[]; activeTrailId?: string; navView?: NavView | "trails";
          sideTabs?: Array<SideTab & { parentTrailId?: string | null; keptTrailId?: string | null }>;
          goals?: Record<string, WorkGoal & { trailId?: string }>;
        };
        const raw = (persisted ?? {}) as LegacyStored;
        const normalized = {
          ...raw,
          chats: Array.isArray(raw.chats) ? raw.chats : raw.trails,
          activeChatId: raw.activeChatId ?? raw.activeTrailId,
          navView: raw.navView === "trails" ? "chats" as const : raw.navView,
          sideTabs: (raw.sideTabs ?? []).map(tab => ({
            ...tab,
            parentChatId: tab.parentChatId ?? tab.parentTrailId ?? null,
            keptChatId: tab.keptChatId ?? tab.keptTrailId ?? null,
          })),
        } as Partial<WorkState>;
        const shaped = ensureShape(normalized);
        const restoreSideStage = shouldRestoreSideStageOnStartup(
          shaped.sideOpen,
          shaped.sideTabs,
          shaped.activeSideTabId,
        );
        const removedProjectIds = new Set(
          (Array.isArray(raw.projects) ? raw.projects : [])
            .map(normalizeProject)
            .filter(isLegacyTutorialProject)
            .map((project) => project.id),
        );
        return {
          ...current,
          ...shaped,
          sideOpen: restoreSideStage,
          pendingComposerAttachments: persistedDraftReferences(raw.pendingComposerAttachments),
          offlineQueue: Array.isArray(raw.offlineQueue) ? raw.offlineQueue.map(item => ({
            ...item, targetKind: (item.targetKind as string) === "trail" ? "chat" as const : item.targetKind,
          })) : [],
          followupQueue: Array.isArray(raw.followupQueue) ? raw.followupQueue.map(item => ({
            ...item,
            targetKind: (item.targetKind as string) === "trail" ? "chat" as const : item.targetKind,
            projectId: removedProjectIds.has(item.projectId) ? shaped.activeProjectId : item.projectId,
          })) : [],
          pausedQueueTargets: Array.isArray(raw.pausedQueueTargets) ? raw.pausedQueueTargets : [],
          goals: raw.goals && typeof raw.goals === "object"
            ? Object.fromEntries(Object.entries(raw.goals).map(([id, goal]) => [id, {
              ...goal, chatId: goal.chatId ?? goal.trailId ?? id,
            }])) : {},
        };
      },
      partialize: (s) => ({
        projects: s.projects.map((p) =>
          p.kind === "filesystem"
            ? {
                ...p,
                // Never persist real repository bytes as localStorage authority.
                files: [],
              }
            : p,
        ),
        activeProjectId: s.activeProjectId,
        activeCodeProjectId: s.activeCodeProjectId,
        codeCloudRepo: s.codeCloudRepo,
        activeApplication: s.activeApplication,
        codeSessionIds: s.codeSessionIds,
        activeCodeSessionId: s.activeCodeSessionId,
        chats: s.chats,
        activeChatId: s.activeChatId,
        drafts: s.drafts,
        pendingComposerAttachments: persistedDraftReferences(s.pendingComposerAttachments),
        draftCreationSkills: s.draftCreationSkills,
        sidebarOpen: s.sidebarOpen,
        sideOpen: s.sideOpen,
        sideFocused: s.sideFocused,
        sideDock: s.sideDock,
        terminalOpen: s.terminalOpen,
        terminalHeight: s.terminalHeight,
        navView: s.navView,
        modelSelection: s.modelSelection,
        modelSelectionMode: s.modelSelectionMode,
        runModes: s.runModes,
        sideTabs: s.sideTabs,
        activeSideTabId: s.activeSideTabId,
        workSurface: s.workSurface,
        offlineQueue: s.offlineQueue,
        followupQueue: s.followupQueue,
        pausedQueueTargets: s.pausedQueueTargets,
        goals: s.goals,
      }),
    },
  ),
);

function hostname(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function useActiveChat() {
  return useWorkStore((s) => s.chats.find((t) => t.id === s.activeChatId) ?? s.chats[0]!);
}

export function useActiveProject(): Project | null {
  return useWorkStore((s) => s.projects.find((p) => p.id === s.activeProjectId) ?? s.projects[0] ?? null);
}

export function useActiveSideTab() {
  return useWorkStore((s) => s.sideTabs.find((t) => t.id === s.activeSideTabId) ?? null);
}

export function useProjectTrails() {
  return useWorkStore(useShallow(selectProjectTrails));
}
