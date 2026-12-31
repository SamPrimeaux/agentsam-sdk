import { useEffect, useMemo, useRef, useState, type PointerEvent, type KeyboardEvent, type CSSProperties } from "react";
import { ChevronDown, Columns2, Copy, FolderOpen, Grid2X2, Maximize2, PanelTop, Plus, RotateCw, X } from "lucide-react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { useWorkStore } from "@/lib/work/store";
import { navigateApp } from "@/lib/work/navigate";
import { queueChatImages } from "@/lib/content/chat-drop-queue";
import { toast } from "sonner";
import { attachSharedTerminal, clearTerminalScrollback, detachSharedTerminal, getSharedTerminalRun, retrySharedTerminal, terminalClipboardAction } from "@/lib/work/terminal-runtime";
import { terminalSessionDisplayTitles, useTerminalSessionStore } from "@/lib/work/terminal-sessions";
import { useSessionAppearance } from "@/lib/work/terminal-appearance";
import { shellCloseTab, shellInspect, shellNewTab, shellOpenExecutionProfiles, shellOpenLauncher, shellRestartSession } from "@/lib/work/terminal-commands";
import { TerminalAppearancePopover } from "./terminal-dialogs";
import { TerminalIcon, CloudTerminalIcon } from "@/lib/icons/terminal-icon";
import { selectTerminalProject, terminalHeaderRoute, terminalWorkspaceMismatch, terminalWorkspaceStart } from "@/lib/work/terminal-attach";
import "./terminal-pane.css";

/**
 * Identifies a terminal by text, not color alone: profile name (when not the theme
 * default) and the working folder, with the color swatch as a redundant cue.
 */
function SessionIdentity({ sessionId, cwd }: { sessionId: string; cwd?: string }) {
  const appearance = useSessionAppearance(sessionId);
  const shell = useTerminalSessionStore(state => state.sessions.find(item => item.id === sessionId)?.shell);
  const folder = cwd && cwd !== "/" ? cwd.split("/").filter(Boolean).pop() : undefined;
  return (
    <>
      <span
        aria-hidden
        className="size-2.5 shrink-0 rounded-sm border border-border"
        style={{ background: appearance.theme.background }}
      />
      {appearance.profileId !== "cms" ? <span className="studio-terminal-tab-meta text-[10px] uppercase opacity-80">{appearance.profileLabel}</span> : null}
      {shell ? <span className="studio-terminal-tab-meta text-[10px] opacity-80">{shell.split("/").pop()}</span> : null}
      {folder ? <span className="studio-terminal-tab-meta max-w-24 truncate text-[10px] opacity-70">{folder}</span> : null}
    </>
  );
}

export function TerminalPane({
  variant = "dock",
  sessionId,
}: {
  variant?: "dock" | "page" | "side";
  sessionId?: string;
}) {
  const activeSessionId = useTerminalSessionStore((s) => s.activeSessionId);
  const sessions = useTerminalSessionStore((s) => s.sessions);
  const splitView = useTerminalSessionStore((s) => s.splitView);
  const gridView = useTerminalSessionStore((s) => s.gridView);
  const gridSessionIds = useTerminalSessionStore((s) => s.gridSessionIds) ?? [];
  const gridColumnFraction = useTerminalSessionStore((s) => s.gridColumnFraction ?? 0.5);
  const gridFirstRowFraction = useTerminalSessionStore((s) => s.gridFirstRowFraction ?? 1 / 3);
  const setGridColumnFraction = useTerminalSessionStore((s) => s.setGridColumnFraction);
  const setGridFirstRowFraction = useTerminalSessionStore((s) => s.setGridFirstRowFraction);
  const gridRef = useRef<HTMLDivElement>(null);
  const secondarySessionId = useTerminalSessionStore((s) => s.secondarySessionId);
  const setSplitView = useTerminalSessionStore((s) => s.setSplitView);
  const setGridView = useTerminalSessionStore((s) => s.setGridView);
  const setGridSession = useTerminalSessionStore((s) => s.setGridSession);
  const setSecondarySession = useTerminalSessionStore((s) => s.setSecondarySession);
  const createSession = useTerminalSessionStore((s) => s.createSession);
  const duplicateSession = useTerminalSessionStore((s) => s.duplicateSession);
  const setActiveSession = useTerminalSessionStore((s) => s.setActiveSession);
  const resolvedSessionId = sessionId || activeSessionId;
  const selectedSession = sessions.find(session => session.id === resolvedSessionId);
  const displayTitles = useMemo(() => terminalSessionDisplayTitles(sessions), [sessions]);
  const sessionStripRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const strip = sessionStripRef.current;
    const active = strip?.querySelector<HTMLElement>('[data-active="true"]');
    if (!strip || !active) return;
    const reveal = () => {
      const bounds = strip.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      if (tab.left < bounds.left) strip.scrollLeft += tab.left - bounds.left;
      else if (tab.right > bounds.right) strip.scrollLeft += tab.right - bounds.right;
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [resolvedSessionId, sessions.length]);
  const project = useWorkStore(selectTerminalProject);
  const pending = useWorkStore((s) => s.pendingCommands);
  const secondarySession = splitView && !gridView
    ? sessions.find((session) => session.id === secondarySessionId && session.id !== resolvedSessionId)
    : undefined;
  // A PTY may be mounted only once: ordered, unique IDs render into independent tile hosts.
  const visibleIds = [...new Set(gridSessionIds)].filter((id) => sessions.some((s) => s.id === id)).slice(0, 5);

  function moveGridHandle(event: PointerEvent<HTMLElement>, kind: "column" | "row") {
    const region = gridRef.current?.getBoundingClientRect();
    if (!region || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (kind === "column" && region.width > 0) setGridColumnFraction((event.clientX - region.left) / region.width);
    if (kind === "row" && region.height > 0) setGridFirstRowFraction((event.clientY - region.top) / region.height);
  }

  function keyGridHandle(event: KeyboardEvent<HTMLElement>, kind: "column" | "row") {
    const delta = (event.key === "ArrowRight" || event.key === "ArrowDown") ? 0.03 :
      (event.key === "ArrowLeft" || event.key === "ArrowUp") ? -0.03 : 0;
    if (!delta) return;
    event.preventDefault();
    if (kind === "column") setGridColumnFraction(gridColumnFraction + delta);
    else setGridFirstRowFraction(gridFirstRowFraction + delta);
  }

  useEffect(() => {
    if (!pending.length) return;
    const cmds = useWorkStore.getState().consumeCommands();
    const run = getSharedTerminalRun(resolvedSessionId);
    if (!run) return;
    void (async () => {
      for (const cmd of cmds) await run(cmd);
    })();
  }, [pending, resolvedSessionId]);

  return (
    <div className="studio-terminal-pane flex h-full min-h-0 w-full min-w-0 flex-col bg-background" data-terminal-session={resolvedSessionId}>
      <div className="studio-terminal-toolbar border-b border-border">
        <div ref={sessionStripRef} className="studio-terminal-session-strip" role="group" aria-label="Terminal sessions">
          {sessions.map((session) => (
            <div key={session.id} className="studio-terminal-tab group flex h-7 min-w-0 items-center rounded-md pr-1 font-mono text-xs text-muted-foreground data-[active=true]:bg-muted data-[active=true]:text-foreground" data-active={session.id === resolvedSessionId}>
              <button
                type="button"
                className="studio-terminal-tab-select flex min-w-0 items-center gap-2 px-2"
                aria-pressed={session.id === resolvedSessionId}
                onClick={() => setActiveSession(session.id)}
                title={(displayTitles.get(session.id) || session.title) + ' · ' + terminalHeaderRoute(session).label + ' · ' + (session.runtimeLabel || session.lane) + (session.cwd ? ' · ' + session.cwd : '')}
                data-terminal-route={terminalHeaderRoute(session).kind}
              >
                {terminalHeaderRoute(session).kind === "local" ? <TerminalIcon size={14} aria-hidden="true"/> : <CloudTerminalIcon size={16} aria-hidden="true"/>}
                <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground data-[state=connected]:bg-primary" data-state={session.state} />
                <span className="studio-terminal-tab-label truncate">{displayTitles.get(session.id) || session.title}</span>
                <SessionIdentity sessionId={session.id} cwd={session.cwd} />
              </button>
              <button type="button" className="studio-terminal-tab-close" aria-label={'Close ' + (displayTitles.get(session.id) || session.title)} onClick={() => void shellCloseTab(session.id)}>
                <X className="size-3" />
              </button>
            </div>
          ))}
        </div>
        <div className="studio-terminal-toolbar-actions" role="group" aria-label="Terminal controls">
          <Button type="button" size="icon-sm" variant="ghost" className="size-7 shrink-0" aria-label="New terminal" onClick={() => createSession(terminalWorkspaceStart(project))}>
            <Plus className="size-3.5" />
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" className="size-7 shrink-0" aria-label="Duplicate terminal cwd" onClick={() => duplicateSession(resolvedSessionId)}>
            <Copy className="size-3.5" />
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" className="size-7 shrink-0" aria-label="Terminal profiles and shells" title="Terminal profiles and shells" onClick={() => shellOpenExecutionProfiles(resolvedSessionId)}>
            <ChevronDown className="size-3.5" />
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" className="size-7 shrink-0" aria-label="Open workspace in application" title="Open workspace in application" onClick={() => shellOpenLauncher(resolvedSessionId)}>
            <FolderOpen className="size-3.5" />
          </Button>
          <TerminalAppearancePopover sessionId={resolvedSessionId} />
          <div className="studio-terminal-layout-actions flex shrink-0 items-center gap-0.5">
            <IconAction size="icon-sm" variant="ghost" label="Single terminal" hint="Focus on the selected terminal" aria-pressed={!splitView && !gridView} onClick={() => { setGridView(false); setSplitView(false); }}>
              <PanelTop className="size-3.5" />
            </IconAction>
            <IconAction
              size="icon-sm" variant="ghost"
              label="Split two terminals"
              aria-pressed={splitView && !gridView}
              hint="Run two independent PTY sessions in adjacent panes"
              onClick={() => {
                if (splitView && !gridView) { setSplitView(false); return; }
                const other = sessions.find((session) => session.id !== resolvedSessionId);
                if (other) setSecondarySession(other.id);
                else {
                  const previous = resolvedSessionId;
                  createSession(terminalWorkspaceStart(project));
                  setSecondarySession(previous);
                }
                setSplitView(true);
              }}
            ><Columns2 className="size-3.5" /></IconAction>
            <IconAction
              size="icon-sm" variant="ghost"
              label={gridView ? "Close tiled terminals" : "Tile terminal sessions"}
              aria-pressed={gridView}
              hint="Monitor up to five independent agents, shells, and servers"
              onClick={() => setGridView(!gridView)}
            ><Grid2X2 className="size-3.5" /></IconAction>
            {variant !== "page" && <IconAction size="icon-sm" variant="ghost" label="Open full terminal workspace" hint="Expand tiled terminals to their own workspace" onClick={() => navigateApp("/admin/cli")}>
              <Maximize2 className="size-3.5" />
            </IconAction>}
            <Button type="button" size="icon-sm" variant="ghost" className="size-7 shrink-0" aria-label="Reconnect selected terminal" disabled={!selectedSession || selectedSession.state === "connected" || selectedSession.state === "connecting"} onClick={() => void retrySharedTerminal(resolvedSessionId)}>
              <RotateCw className="size-3.5" />
            </Button>
          </div>
        </div>
      </div>
      {variant === "dock" ? (
        <div className="flex h-8 shrink-0 items-center gap-2 border-t border-border px-2">
          <span className="px-1 font-mono text-[11px] tracking-wide text-muted-foreground uppercase">Terminal</span>
          <span className="truncate font-mono text-[11px] text-clay">{project?.name || 'No project selected'}</span>
          <Button type="button" size="icon-sm" variant="ghost" className="ml-auto size-7" aria-label="Close terminal" onClick={() => useWorkStore.getState().setTerminalOpen(false)}>
            <X className="size-3.5" />
          </Button>
        </div>
      ) : null}
      <div className="terminal-tiles-region min-h-0 min-w-0 flex-1">
        {gridView ? (
          <div
            ref={gridRef}
            className="terminal-tile-grid"
            data-testid="terminal-tile-grid"
            style={{
              "--terminal-grid-column": (gridColumnFraction * 100) + "%",
              "--terminal-grid-first-row": (gridFirstRowFraction * 100) + "%",
            } as CSSProperties}
          >
            {visibleIds.map((id, index) => {
              const session = sessions.find((s) => s.id === id)!;
              return (
                <section key={id} className="terminal-tile" data-selected={id === resolvedSessionId} data-last={visibleIds.length === 5 && index === 4} aria-label={'Terminal tile ' + (index + 1)}>
                  <div className="terminal-tile-toolbar">
                    <button type="button" onClick={() => setActiveSession(id)} aria-label={'Focus ' + (displayTitles.get(id) || session.title)} className="flex min-w-0 items-center gap-2 text-xs text-foreground">
                      <span className="text-muted-foreground">{index + 1}</span>
                      {terminalHeaderRoute(session).kind === "local" ? <TerminalIcon size={14} aria-hidden="true"/> : <CloudTerminalIcon size={16} aria-hidden="true"/>}
              <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground data-[state=connected]:bg-primary" data-state={session.state} />
                      <span className="truncate">{displayTitles.get(session.id) || session.title}</span>
                    </button>
                    <TerminalAppearancePopover sessionId={id} />
                    <select aria-label={'Terminal ' + (index + 1) + ' session'} className="ml-auto max-w-[44%] truncate rounded bg-transparent text-[11px] text-muted-foreground" value={id} onChange={(event) => setGridSession(index, event.target.value)}>
                      {sessions.filter((s) => s.id === id || !visibleIds.includes(s.id)).map((s) => <option key={s.id} value={s.id}>{displayTitles.get(s.id) || s.title}</option>)}
                    </select>
                  </div>
                  <TerminalViewport sessionId={id} />
                </section>
              );
            })}
            {visibleIds.length < 5 && (
              <div className="terminal-tile-empty">
                <Button type="button" variant="ghost" size="sm" className="gap-2 text-muted-foreground" onClick={() => createSession(terminalWorkspaceStart(project))}>
                  <Plus className="size-4" /> New terminal tile
                </Button>
              </div>
            )}
            {visibleIds.length > 1 && (
              <>
                <div role="separator" tabIndex={0} aria-label="Resize terminal columns" aria-orientation="vertical"
                  aria-valuenow={Math.round(gridColumnFraction * 100)} aria-valuemin={22} aria-valuemax={78}
                  className="terminal-grid-resize terminal-grid-resize-column"
                  onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault(); }}
                  onPointerMove={(event) => moveGridHandle(event, "column")}
                  onKeyDown={(event) => keyGridHandle(event, "column")}
                  onDoubleClick={() => setGridColumnFraction(0.5)}
                />
                <div role="separator" tabIndex={0} aria-label="Resize terminal rows" aria-orientation="horizontal"
                  aria-valuenow={Math.round(gridFirstRowFraction * 100)} aria-valuemin={20} aria-valuemax={55}
                  className="terminal-grid-resize terminal-grid-resize-row"
                  onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault(); }}
                  onPointerMove={(event) => moveGridHandle(event, "row")}
                  onKeyDown={(event) => keyGridHandle(event, "row")}
                  onDoubleClick={() => setGridFirstRowFraction(1 / 3)}
                />
              </>
            )}
          </div>
        ) : (
          <div className="terminal-two-pane" data-split={Boolean(secondarySession)}>
            <TerminalViewport sessionId={resolvedSessionId} />
            {secondarySession && (
              <section className="terminal-adjacent min-h-0 min-w-0" aria-label="Adjacent terminal">
                <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border/60 px-2">
                  <span className="font-mono text-[11px] text-muted-foreground">Adjacent PTY</span>
                  <TerminalAppearancePopover sessionId={secondarySession.id} />
                  <select aria-label="Choose adjacent terminal session" className="ml-auto min-w-0 max-w-[60%] rounded bg-transparent px-1 text-xs text-foreground outline-offset-2" value={secondarySession.id} onChange={(event) => setSecondarySession(event.target.value)}>
                    {sessions.filter((s) => s.id !== resolvedSessionId).map((s) => <option key={s.id} value={s.id}>{displayTitles.get(s.id) || s.title} · {s.state}</option>)}
                  </select>
                </div>
                <TerminalViewport sessionId={secondarySession.id} />
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Mount each PTY into exactly one host; splitting never duplicates a terminal element. */
function TerminalViewport({ sessionId }: { sessionId: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const project = useWorkStore(selectTerminalProject);
  const projectRef = useRef(project);
  projectRef.current = project;
  const appearance = useSessionAppearance(sessionId);
  const session = useTerminalSessionStore(s => s.sessions.find(item => item.id === sessionId));
  const codeActive = useWorkStore(s => s.activeApplication === "code");
  const createSession = useTerminalSessionStore(s => s.createSession);
  const [dismissedNotice, setDismissedNotice] = useState<string | null>(null);
  const [contextPosition, setContextPosition] = useState<{ x: number; y: number } | null>(null);
  const contextRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!contextPosition) return;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (!contextRef.current?.contains(event.target as Node)) setContextPosition(null);
    };
    const keyboard = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setContextPosition(null);
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", keyboard);
    contextRef.current?.querySelector("button")?.focus();
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", keyboard);
    };
  }, [contextPosition]);
  const workspaceRoot = codeActive && project?.kind === "filesystem" ? project.workspaceRoot : undefined;
  const mismatch = session?.state === "connected" && workspaceRoot ? terminalWorkspaceMismatch(session, workspaceRoot) : null;
  const noticeKey = mismatch ? JSON.stringify([project?.id, sessionId, workspaceRoot, mismatch, session?.cwd]) : null;
  const failed = session?.state === "disconnected" || session?.state === "error" || session?.state === "degraded" || session?.state === "exited";

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    void attachSharedTerminal(host, () => projectRef.current, sessionId).then(() => {
      if (cancelled) detachSharedTerminal(host, sessionId);
    }).catch(() => {
      if (!cancelled) useTerminalSessionStore.getState().patchSession(sessionId, { state: "error", error: "Terminal initialization failed" });
    });
    return () => {
      cancelled = true;
      detachSharedTerminal(host, sessionId);
    };
  }, [sessionId]);

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    {noticeKey && noticeKey !== dismissedNotice && <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-2 text-xs">
      <span className="min-w-0 flex-1 text-muted-foreground">{mismatch === "environment" ? "This terminal is running in a different environment." : "This terminal started outside the selected project."} You can keep using it.</span>
      <Button size="sm" variant="ghost" onClick={() => setDismissedNotice(noticeKey)}>Dismiss</Button>
      <Button size="sm" variant="outline" onClick={() => createSession(terminalWorkspaceStart(project))}>New project terminal</Button>
    </div>}
    {failed && <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-2 text-xs">
      <div className="min-w-0 flex-1">
        <div className="font-medium">{session?.state === "exited" ? "Shell exited" : session?.error?.startsWith("daemon_restarted:") ? "Terminal session closed — the daemon restarted" : session?.state === "degraded" ? "Terminal attach unconfirmed" : "Terminal disconnected"}</div>
        <div className="truncate text-muted-foreground" title={session?.error}>{session?.runtimeLabel || session?.lane}{session?.error ? ` · ${session.error}` : ""}</div>
      </div>
      <Button size="sm" variant="outline" onClick={() => void retrySharedTerminal(sessionId, hostRef.current, () => projectRef.current)}><RotateCw className="size-3.5" /> {session?.error?.startsWith("daemon_restarted:") ? "Start new shell" : "Retry"}</Button>
    </div>}
    {session?.state === "connecting" && <div role="status" className="shrink-0 border-b border-border px-3 py-2 text-xs text-muted-foreground">Connecting to {session.runtimeLabel || session.lane}…</div>}
    <div
    ref={hostRef}
    data-terminal-viewport={sessionId}
    onContextMenuCapture={(event) => {
      event.preventDefault();
      event.stopPropagation();
      setContextPosition({ x: Math.max(8, Math.min(event.clientX, window.innerWidth - 240)), y: Math.max(8, Math.min(event.clientY, window.innerHeight - 350)) });
    }}
    style={{ "--color-background": appearance.theme.background } as CSSProperties}
    className="terminal-host min-h-0 min-w-0 flex-1 px-1 pb-[env(safe-area-inset-bottom)]"
    onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
    onDrop={(event) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      event.stopPropagation();
      const chatId = useWorkStore.getState().activeChatId;
      queueChatImages(chatId, Array.from(event.dataTransfer.files));
      navigateApp("/admin/agentsam");
      toast("Opening Chat to attach files — no terminal input sent.");
    }}
  />
  {contextPosition && createPortal(<div ref={contextRef} role="menu" aria-label="Terminal actions" className="fixed z-[10000] grid min-w-52 gap-0.5 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl" style={{ left: contextPosition.x, top: contextPosition.y }}>
    {([
      ["Copy Selection", () => terminalClipboardAction(sessionId, "copy")],
      ["Paste", () => terminalClipboardAction(sessionId, "paste")],
      ["Select All", () => terminalClipboardAction(sessionId, "select_all")],
      ["Copy Scrollback", () => terminalClipboardAction(sessionId, "copy_output")],
      ["Clear Scrollback", () => clearTerminalScrollback(sessionId)],
      ["Terminal Inspector", () => shellInspect(sessionId)],
      ["Duplicate Session", () => shellNewTab(sessionId)],
      ["Restart Session…", () => shellRestartSession(sessionId)],
      ["Terminal Profiles…", () => shellOpenExecutionProfiles(sessionId)],
      ["Open Workspace In…", () => shellOpenLauncher(sessionId)],
    ] as const).map(([label, run]) => <button key={label} type="button" role="menuitem" className="rounded px-3 py-1.5 text-left text-sm hover:bg-accent focus:bg-accent" onClick={() => { setContextPosition(null); void run(); }}>{label}</button>)}
  </div>, document.body)}
  </div>;
}
