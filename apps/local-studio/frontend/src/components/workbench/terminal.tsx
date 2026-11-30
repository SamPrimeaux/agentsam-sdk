import { useEffect, useRef, type PointerEvent, type KeyboardEvent, type CSSProperties } from "react";
import { Columns2, Copy, Grid2X2, Maximize2, Palette, PanelTop, Plus, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { useActiveProject, useWorkStore } from "@/lib/work/store";
import { navigateApp } from "@/lib/work/navigate";
import { queueChatImages } from "@/lib/content/chat-drop-queue";
import { toast } from "sonner";
import { attachSharedTerminal, detachSharedTerminal, getSharedTerminalRun } from "@/lib/work/terminal-runtime";
import { useTerminalSessionStore } from "@/lib/work/terminal-sessions";
import { useSessionAppearance } from "@/lib/work/terminal-appearance";
import { useTerminalUiStore } from "@/lib/work/terminal-commands";
import { useActiveCompanion, useCompanionLibrarySettings } from "../../../agentsam/CompanionContext";
import { INNERANIMAL_COMPANIONS, COMPANION_STATE_LABELS, companionStateAsset, resolveCompanion, extendBuiltInCompanion } from "../../../agentsam/companions";

/** A presentation-only animation picker. One selection per persisted PTY session. */
function SessionCompanionPicker({ sessionId }: { sessionId: string }) {
  const activeCompanion = useActiveCompanion();
  const library = useCompanionLibrarySettings();
  const scenes = library.scenes || [];
  const session = useTerminalSessionStore((s) => s.sessions.find((item) => item.id === sessionId));
  const patchSession = useTerminalSessionStore((s) => s.patchSession);
  const companions = [
    ...INNERANIMAL_COMPANIONS.filter((item) => item.selectable).map((item) => extendBuiltInCompanion(item, library.builtInAnimations)),
    ...library.customCompanions.map((item) => resolveCompanion(item.id, library.customCompanions)),
  ];
  const selected = companions.find((item) => item.id === session?.companionId) || companions[0];
  const stateId = session?.animationStateId || 'idle';
  const selectedGallery = selected.galleryStates?.find((item) => item.id === stateId);
  const src = selectedGallery?.src || companionStateAsset(selected, stateId);
  const selectedScene = scenes.find((item) => item.id === session?.sceneId);
  const selectedValue = selectedScene ? 'scene:' + selectedScene.id :
    selected.id + ':' + (selectedGallery || selected.states[stateId] ? stateId : 'idle');
  return <div className="flex shrink-0 items-center gap-1" aria-label="Terminal companion scene">
    {selectedScene ? <div className="relative size-6 shrink-0 overflow-hidden rounded border border-border bg-muted/30 bg-[image:var(--terminal-scene-background)] bg-cover"
      style={{ '--terminal-scene-background': selectedScene.backgroundUrl ? 'url(' + JSON.stringify(selectedScene.backgroundUrl) + ')' : 'none' } as CSSProperties}>
      {selectedScene.layers.map((layer) => {
        const profile = companions.find((item) => item.id === layer.companionId) || selected;
        const image = profile.galleryStates?.find((item) => item.id === layer.stateId)?.src || companionStateAsset(profile, layer.stateId);
        return image ? <img key={layer.id} src={image} alt="" aria-hidden="true" className="pointer-events-none absolute left-[var(--terminal-layer-left)] top-[var(--terminal-layer-top)] w-[var(--terminal-layer-width)] -translate-x-1/2 -translate-y-1/2 object-contain"
          style={{ '--terminal-layer-left': layer.x + '%', '--terminal-layer-top': layer.y + '%', '--terminal-layer-width': (45 * layer.scale) + '%' } as CSSProperties} /> : null;
      })}
    </div> : src ? <img src={src} alt="" aria-hidden="true" className="size-5 shrink-0 object-contain" /> : null}
    <select aria-label="Companion or scene for this terminal" value={selectedValue}
      onChange={(event) => {
        if (event.target.value.startsWith('scene:')) {
          patchSession(sessionId, { sceneId: event.target.value.slice(6) });
        } else {
          const [companionId, animationStateId] = event.target.value.split(':');
          patchSession(sessionId, { sceneId: undefined, companionId, animationStateId });
        }
      }}
      className="w-24 min-w-0 truncate rounded border border-border bg-background px-1 py-1 text-[10px] text-foreground focus-visible:outline-primary">
      {scenes.length > 0 ? <optgroup label="Scenes">
        {scenes.map((scene) => <option key={scene.id} value={'scene:' + scene.id}>{scene.name}</option>)}
      </optgroup> : null}
      {companions.map((companion) => {
        const states = companion.galleryStates?.map((state) => ({ id: state.id, label: state.label })) ||
          [...new Set([...COMPANION_STATE_LABELS.map((state) => state.id), ...Object.keys(companion.states)])]
            .map((id) => ({ id, label: COMPANION_STATE_LABELS.find((state) => state.id === id)?.label || id.replace(/-/g, ' ') }));
        return <optgroup key={companion.id} label={companion.name}>
          {states.map((state) => <option key={state.id} value={companion.id + ':' + state.id}>{companion.name} · {state.label}</option>)}
        </optgroup>;
      })}
    </select>
  </div>;
}

/**
 * Identifies a terminal by text, not color alone: profile name (when not the theme
 * default) and the working folder, with the color swatch as a redundant cue.
 */
function SessionIdentity({ sessionId, cwd }: { sessionId: string; cwd?: string }) {
  const appearance = useSessionAppearance(sessionId);
  const folder = cwd && cwd !== "/" ? cwd.split("/").filter(Boolean).pop() : undefined;
  return (
    <>
      <span
        aria-hidden
        className="size-2.5 shrink-0 rounded-sm border border-border"
        style={{ background: appearance.theme.background }}
      />
      {appearance.profileId !== "cms" ? <span className="text-[10px] uppercase opacity-80">{appearance.profileLabel}</span> : null}
      {folder ? <span className="max-w-24 truncate text-[10px] opacity-70">{folder}</span> : null}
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
  const closeSession = useTerminalSessionStore((s) => s.closeSession);
  const duplicateSession = useTerminalSessionStore((s) => s.duplicateSession);
  const setActiveSession = useTerminalSessionStore((s) => s.setActiveSession);
  const resolvedSessionId = sessionId || activeSessionId;
  const project = useActiveProject();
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
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background" data-terminal-session={resolvedSessionId}>
      <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-1">
        {sessions.map((session) => (
          <div key={session.id} className="group flex h-7 shrink-0 items-center rounded-md pr-1 font-mono text-xs text-muted-foreground data-[active=true]:bg-muted data-[active=true]:text-foreground" data-active={session.id === resolvedSessionId}>
            <button
              type="button"
              className="flex min-w-0 items-center gap-2 px-2"
              onClick={() => setActiveSession(session.id)}
              title={'' + (session.runtimeLabel || session.lane) + (session.cwd ? ' · ' + session.cwd : '')}
            >
              <span className="size-1.5 rounded-full bg-muted-foreground data-[state=connected]:bg-primary" data-state={session.state} />
              <span>{session.title}</span>
              <SessionIdentity sessionId={session.id} cwd={session.cwd} />
            </button>
            <button type="button" className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" aria-label={'Close ' + session.title} onClick={() => closeSession(session.id)}>
              <X className="size-3" />
            </button>
          </div>
        ))}
        <Button type="button" size="icon-sm" variant="ghost" className="size-7 shrink-0" aria-label="New terminal" onClick={() => createSession({ cwd: project?.workspaceRoot || undefined })}>
          <Plus className="size-3.5" />
        </Button>
        <Button type="button" size="icon-sm" variant="ghost" className="size-7 shrink-0" aria-label="Duplicate terminal cwd" onClick={() => duplicateSession(resolvedSessionId)}>
          <Copy className="size-3.5" />
        </Button>
        <Button type="button" size="icon-sm" variant="ghost" className="size-7 shrink-0" aria-label="Terminal appearance" title="Colors, font size, and line height for this terminal" onClick={() => useTerminalUiStore.getState().open({ kind: "appearance", sessionId: resolvedSessionId })}>
          <Palette className="size-3.5" />
        </Button>
        <SessionCompanionPicker sessionId={resolvedSessionId} />
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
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
                createSession({ cwd: project?.workspaceRoot || undefined });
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
          <Button type="button" size="icon-sm" variant="ghost" className="size-7 shrink-0" aria-label="Reconnect terminal" onClick={() => window.location.reload()}>
            <RotateCw className="size-3.5" />
          </Button>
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
                    <button type="button" onClick={() => setActiveSession(id)} aria-label={'Focus ' + session.title} className="flex min-w-0 items-center gap-2 text-xs text-foreground">
                      <span className="text-muted-foreground">{index + 1}</span>
                      <span className="size-1.5 rounded-full bg-muted-foreground data-[state=connected]:bg-primary" data-state={session.state} />
                      <span className="truncate">{session.title}</span>
                    </button>
                    <SessionCompanionPicker sessionId={id} />
                    <select aria-label={'Terminal ' + (index + 1) + ' session'} className="ml-auto max-w-[44%] truncate rounded bg-transparent text-[11px] text-muted-foreground" value={id} onChange={(event) => setGridSession(index, event.target.value)}>
                      {sessions.filter((s) => s.id === id || !visibleIds.includes(s.id)).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                    </select>
                  </div>
                  <TerminalViewport sessionId={id} />
                </section>
              );
            })}
            {visibleIds.length < 5 && (
              <div className="terminal-tile-empty">
                <Button type="button" variant="ghost" size="sm" className="gap-2 text-muted-foreground" onClick={() => createSession({ cwd: project?.workspaceRoot || undefined })}>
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
                  <SessionCompanionPicker sessionId={secondarySession.id} />
                  <select aria-label="Choose adjacent terminal session" className="ml-auto min-w-0 max-w-[60%] rounded bg-transparent px-1 text-xs text-foreground outline-offset-2" value={secondarySession.id} onChange={(event) => setSecondarySession(event.target.value)}>
                    {sessions.filter((s) => s.id !== resolvedSessionId).map((s) => <option key={s.id} value={s.id}>{s.title} · {s.state}</option>)}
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
  const project = useActiveProject();
  const projectRef = useRef(project);
  projectRef.current = project;
  const appearance = useSessionAppearance(sessionId);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    void attachSharedTerminal(host, () => projectRef.current, sessionId).then(() => {
      if (cancelled) detachSharedTerminal(host, sessionId);
    });
    return () => {
      cancelled = true;
      detachSharedTerminal(host, sessionId);
    };
  }, [sessionId]);

  return <div
    ref={hostRef}
    data-terminal-viewport={sessionId}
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
      toast("Opening Chat to attach screenshot — no terminal input sent.");
    }}
  />;
}
