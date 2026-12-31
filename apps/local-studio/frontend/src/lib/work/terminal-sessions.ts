import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type TerminalExecutionProfile = {
  id: string;
  name: string;
  shell: string;
  cwd?: string;
};

export type StudioTerminalSession = {
  id: string;
  title: string;
  connectionId: string;
  instanceId?: string;
  lane: "local" | "remote" | "sandbox";
  /** Selected provider adapter; independent from location and isolation. */
  runtimeProviderId?: string;
  executionLocation?: "local" | "remote";
  isolationMode?: "none" | "container" | "sandbox";
  cwd?: string;
  cwdMode?: "machine" | "project";
  ptySlot: number;
  state: "connecting" | "connected" | "exited" | "disconnected" | "error" | "degraded";
  shell?: string;
  executionProfileId?: string;
  /** Stable daemon-owned PTY identity; survives UI reloads and socket detach. */
  runtimeSessionId?: string;
  /** Explicit transport selection, confirmed only when the PTY attaches. Never a credential. */
  runtimeTransport?: "native" | "hosted";
  /** Durable terminal_sessions row id recorded at hosted connect. */
  terminalSessionRecordId?: string;
  /** Daemon shell process identity from session_attached, when reported. */
  daemonPid?: number;
  daemonStartedAt?: string;
  runtimeLabel?: string;
  /** Presentation-only selection. Never written into the PTY stream. */
  companionId?: string;
  animationStateId?: string;
  sceneId?: string;
  error?: string;
};

type TerminalSessionState = {
  sessions: StudioTerminalSession[];
  activeSessionId: string;
  splitView: boolean;
  secondarySessionId: string | null;
  /** A persisted, ordered set of independent PTY sessions visible in tile mode. */
  gridView: boolean;
  gridSessionIds: string[];
  gridColumnFraction: number;
  gridFirstRowFraction: number;
  setGridColumnFraction(value: number): void;
  setGridFirstRowFraction(value: number): void;
  setGridView(enabled: boolean): void;
  setGridSession(slot: number, id: string): void;
  setSplitView(enabled: boolean): void;
  setSecondarySession(id: string | null): void;
  executionProfiles: TerminalExecutionProfile[];
  defaultExecutionProfileId?: string;
  saveExecutionProfile(profile: TerminalExecutionProfile): void;
  deleteExecutionProfile(id: string): void;
  setDefaultExecutionProfile(id?: string): void;
  createSession(input?: Partial<Pick<StudioTerminalSession, "title" | "shell" | "executionProfileId" | "cwd" | "cwdMode" | "connectionId" | "instanceId" | "lane" | "runtimeLabel" | "runtimeProviderId" | "runtimeTransport" | "executionLocation" | "isolationMode" | "companionId" | "animationStateId" | "sceneId">>): string;
  closeSession(id: string): void;
  renameSession(id: string, title: string): void;
  duplicateSession(id: string): string;
  setActiveSession(id: string): void;
  patchSession(id: string, patch: Partial<StudioTerminalSession>): void;
};

const INITIAL_SESSION_ID = "term_local_1";
const initialSession: StudioTerminalSession = {
  id: INITIAL_SESSION_ID,
  title: "Terminal",
  connectionId: "runtime-auto",
  lane: "local",
  ptySlot: 0,
  state: "connecting",
  runtimeLabel: "Resolving runtime",
};

/** Display numbering is workspace-wide, independent of transport-owned PTY slots. */
function defaultTerminalNumber(title: string): number | undefined {
  const match = /^Terminal(?: ([1-9]\d*))?$/.exec(title);
  if (!match) return undefined;
  const value = Number(match[1] || 1);
  return Number.isSafeInteger(value) ? value : undefined;
}

function nextAvailableTerminalNumber(used: Set<number>): number {
  let number = 1;
  while (used.has(number)) number++;
  return number;
}

/**
 * Older sessions may have the same automatic title because attaching a PTY
 * replaces "runtime-auto" with its resolved connection id. Disambiguate
 * those labels for display without changing stored session or PTY identity.
 */
export function terminalSessionDisplayTitles(sessions: readonly Pick<StudioTerminalSession, "id" | "title">[]): Map<string, string> {
  const reserved = new Set(sessions.map(session => defaultTerminalNumber(session.title)).filter((value): value is number => value !== undefined));
  const seen = new Set<number>();
  const titles = new Map<string, string>();
  for (const session of sessions) {
    const number = defaultTerminalNumber(session.title);
    if (number === undefined || !seen.has(number)) {
      if (number !== undefined) seen.add(number);
      titles.set(session.id, session.title);
      continue;
    }
    const next = nextAvailableTerminalNumber(reserved);
    reserved.add(next);
    titles.set(session.id, `Terminal ${next}`);
  }
  return titles;
}

function nextDefaultTerminalTitle(sessions: readonly StudioTerminalSession[]): string {
  const used = new Set([...terminalSessionDisplayTitles(sessions).values()].map(defaultTerminalNumber).filter((value): value is number => value !== undefined));
  return `Terminal ${nextAvailableTerminalNumber(used)}`;
}

function nextId() {
  return `term_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export const useTerminalSessionStore = create<TerminalSessionState>()(
  persist(
    (set, get) => ({
      executionProfiles: [],
      saveExecutionProfile(profile) {
        const name = profile.name.trim();
        const shell = profile.shell.trim();
        const cwd = profile.cwd?.trim();
        if (!profile.id || !name || /[\x00\r\n]/.test(shell) || (cwd && /[\x00\r\n]/.test(cwd))) return;
        const clean = { id: profile.id, name, shell, cwd: cwd || undefined };
        set(state => ({ executionProfiles: [...state.executionProfiles.filter(item => item.id !== clean.id), clean] }));
      },
      deleteExecutionProfile(id) {
        set(state => ({
          executionProfiles: state.executionProfiles.filter(item => item.id !== id),
          defaultExecutionProfileId: state.defaultExecutionProfileId === id ? undefined : state.defaultExecutionProfileId,
        }));
      },
      setDefaultExecutionProfile(id) {
        if (id && !get().executionProfiles.some(item => item.id === id)) return;
        set({ defaultExecutionProfileId: id });
      },
      sessions: [initialSession],
      activeSessionId: INITIAL_SESSION_ID,
      splitView: false,
      secondarySessionId: null,
      gridView: false,
      gridSessionIds: [],
      gridColumnFraction: 0.5,
      gridFirstRowFraction: 1 / 3,
      setGridColumnFraction(value) {
        if (!Number.isFinite(value)) return;
        set({ gridColumnFraction: Math.min(0.78, Math.max(0.22, value)) });
      },
      setGridFirstRowFraction(value) {
        if (!Number.isFinite(value)) return;
        set({ gridFirstRowFraction: Math.min(0.55, Math.max(0.2, value)) });
      },
      setGridView(enabled) {
        set((state) => {
          if (!enabled) return { gridView: false };
          const validIds = new Set(state.sessions.map((session) => session.id));
          const ids = [state.activeSessionId, ...(state.gridSessionIds ?? []), ...state.sessions.map((session) => session.id)];
          const gridSessionIds = [...new Set(ids)].filter((id) => validIds.has(id)).slice(0, 5);
          return { gridView: true, splitView: false, gridSessionIds };
        });
      },
      setGridSession(slot, id) {
        if (!Number.isInteger(slot) || slot < 0 || slot >= 5) return;
        set((state) => {
          if (!state.sessions.some((session) => session.id === id)) return state;
          const ids = [...(state.gridSessionIds ?? [])];
          if (slot >= ids.length) return state;
          const previous = ids.indexOf(id);
          if (previous >= 0 && previous !== slot) ids[previous] = ids[slot]!;
          ids[slot] = id;
          return { gridSessionIds: ids, activeSessionId: id };
        });
      },
      setSplitView(enabled) {
        set((state) => ({
          splitView: enabled && state.sessions.some((session) => session.id !== state.activeSessionId),
          gridView: false,
        }));
      },
      setSecondarySession(id) {
        set((state) => ({
          secondarySessionId: id && id !== state.activeSessionId && state.sessions.some((session) => session.id === id)
            ? id : null,
        }));
      },
      createSession(input = {}) {
        const profile = get().executionProfiles.find(item => item.id === (input.executionProfileId ?? (input.shell === undefined ? get().defaultExecutionProfileId : undefined)));
        const connectionId = input.connectionId || "runtime-auto";
        const localSessions = get().sessions.filter((item) => item.connectionId === connectionId);
        const slot = localSessions.reduce((max, item) => Math.max(max, item.ptySlot), -1) + 1;
        const id = nextId();
        const session: StudioTerminalSession = {
          id,
          title: input.title || nextDefaultTerminalTitle(get().sessions),
          connectionId,
          instanceId: input.instanceId,
          lane: input.lane || "local",
          runtimeProviderId: input.runtimeProviderId,
          runtimeTransport: input.runtimeTransport,
          executionLocation: input.executionLocation,
          isolationMode: input.isolationMode,
          cwd: input.cwd ?? profile?.cwd,
          shell: (input.shell ?? profile?.shell) || undefined,
          executionProfileId: input.executionProfileId ?? (input.shell === undefined ? profile?.id : undefined),
          cwdMode: input.cwdMode,
          ptySlot: slot,
          state: "connecting",
          runtimeLabel: input.runtimeLabel || "Resolving runtime",
          companionId: input.companionId,
          animationStateId: input.animationStateId,
          sceneId: input.sceneId,
        };
        set((state) => {
          const gridSessionIds = state.gridView
            ? (state.gridSessionIds ?? []).length < 5
              ? [...(state.gridSessionIds ?? []), id]
              : (state.gridSessionIds ?? []).map((existing) => existing === state.activeSessionId ? id : existing)
            : state.gridSessionIds;
          return { sessions: [...state.sessions, session], activeSessionId: id, gridSessionIds };
        });
        return id;
      },
      closeSession(id) {
        set((state) => {
          const index = state.sessions.findIndex((item) => item.id === id);
          const remaining = state.sessions.filter((item) => item.id !== id);
          if (!remaining.length) {
            // The closed PTY was disposed. A fresh UI identity must boot a new PTY,
            // not leave the mounted viewport referencing the closed runtime.
            const id = nextId();
            const profile = state.executionProfiles.find(item => item.id === state.defaultExecutionProfileId);
            return { sessions: [{ ...initialSession, id, shell: profile?.shell || undefined, executionProfileId: profile?.id }], activeSessionId: id, splitView: false, secondarySessionId: null, gridView: false, gridSessionIds: [] };
          }
          const next = remaining[Math.min(Math.max(index, 0), remaining.length - 1)]!;
          const activeSessionId = state.activeSessionId === id ? next.id : state.activeSessionId;
          const secondarySessionId = state.secondarySessionId === id
            ? remaining.find((session) => session.id !== activeSessionId)?.id ?? null
            : state.secondarySessionId;
          return { sessions: remaining, activeSessionId, secondarySessionId,
            gridSessionIds: (state.gridSessionIds ?? []).filter((sessionId) => sessionId !== id),
            gridView: state.gridView && remaining.length > 0,
            splitView: state.splitView && secondarySessionId !== null && secondarySessionId !== activeSessionId };
        });
      },
      renameSession(id, title) {
        const clean = title.trim();
        if (!clean) return;
        set((state) => ({ sessions: state.sessions.map((item) => (item.id === id ? { ...item, title: clean } : item)) }));
      },
      duplicateSession(id) {
        const source = get().sessions.find((item) => item.id === id);
        return get().createSession({
          cwd: source?.cwd,
          shell: source?.shell ?? "",
          executionProfileId: source?.executionProfileId,
          cwdMode: source?.cwdMode,
          connectionId: source?.connectionId,
          instanceId: source?.instanceId,
          lane: source?.lane,
          runtimeProviderId: source?.runtimeProviderId,
          runtimeTransport: source?.runtimeTransport,
          executionLocation: source?.executionLocation,
          isolationMode: source?.isolationMode,
          runtimeLabel: source?.runtimeLabel,
          companionId: source?.companionId,
          animationStateId: source?.animationStateId,
          sceneId: source?.sceneId,
        });
      },
      setActiveSession(id) {
        set((state) => {
          if (!state.sessions.some((item) => item.id === id)) return state;
          // Selecting the adjacent terminal swaps the panes; never mount a PTY twice.
          const secondarySessionId = state.splitView && state.secondarySessionId === id
            ? state.activeSessionId : state.secondarySessionId;
          const gridSessionIds = state.gridView && !(state.gridSessionIds ?? []).includes(id)
            ? (state.gridSessionIds ?? []).length < 5
              ? [...(state.gridSessionIds ?? []), id]
              : (state.gridSessionIds ?? []).map((sessionId, index) => index === 0 ? id : sessionId)
            : state.gridSessionIds;
          return { activeSessionId: id, secondarySessionId, gridSessionIds };
        });
      },
      patchSession(id, patch) {
        set((state) => ({ sessions: state.sessions.map((item) => (item.id === id ? { ...item, ...patch } : item)) }));
      },
    }),
    {
      name: "agentsam-terminal-sessions-v1",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        sessions: state.sessions.map((item) => ({ ...item, state: "disconnected" as const, error: undefined })),
        executionProfiles: state.executionProfiles,
        defaultExecutionProfileId: state.defaultExecutionProfileId,
        activeSessionId: state.activeSessionId,
        splitView: state.splitView,
        secondarySessionId: state.secondarySessionId,
        gridView: state.gridView,
        gridSessionIds: state.gridSessionIds,
        gridColumnFraction: state.gridColumnFraction,
        gridFirstRowFraction: state.gridFirstRowFraction,
      }),
    },
  ),
);

export function activeTerminalSession() {
  const state = useTerminalSessionStore.getState();
  return state.sessions.find((item) => item.id === state.activeSessionId) || state.sessions[0]!;
}
