import { BrowserStage, FilesStage, DatabaseStage, TerminalPane, CreativeWorkspaceStage } from "@/components/workbench/deferred-surfaces";
import { useEffect, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type ReactNode } from "react";
import { AgentConversationSurface } from "@inneranimalmedia/agentsam-workbench/agent";
import { Box, Database, ExternalLink, FileCode, Film, Globe, Layers, Maximize2, Minimize2, MoreHorizontal, Plus, Target, Users, X, LayoutGrid, ArrowLeft, ArrowRight, GripVertical, LoaderCircle, CheckCircle2, PanelLeftClose, PanelRightClose } from "lucide-react";
import { TerminalIcon } from "@/lib/icons/terminal-icon";
import { Button } from "@/components/ui/button";
import { SplitHandle } from "@/components/shell/split-handle";
import { IconAction } from "@/components/ui/icon-action";
import { AnnotationToggle } from "../../../agentsam/AnnotationHelper";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Composer } from "@/components/workbench/composer";
import { GoalGuruHost } from "@/components/goals/GoalGuruHost";
import { MessageList } from "@/components/workbench/thread";
import { CompanionStage } from "../../../agentsam/CompanionStage";
import { ConversationDocumentStage } from "@/components/workbench/conversation-document-stage";
import { ArtifactsStage } from "@/components/workbench/artifacts";
import { AppLibraryStage } from "@/components/workbench/app-library-stage";
import { NewTabStage } from "@/components/workbench/new-tab-stage";
import { ItemStage } from "@/components/workbench/item-stage";
import { StageIcon, TabItemIcon } from "@/components/workbench/stage-icons";
import { AppPreviewStage } from "@/components/workbench/app-preview-stage";
import { PluginSideStage } from "@/components/workbench/plugin-side-stage";
import { MovieModeSurface } from "@/components/media/MovieModeSurface";
import { DataArtifactStage } from "@/components/workbench/data-artifact-stage";
import { cn } from "@/lib/utils";
import { useWorkStore } from "@/lib/work/store";
import { getTauriInvoke } from "@/lib/desktop/tauri";
import { consumePendingDatabaseAssistantContext } from "@/lib/database/assistantContext";
import { consumePendingCadAssistantContext } from "@/lib/cad/assistantContext";
import { reloadSideStageRegistry, useSideStageRegistry } from "../../../agentsam/side-stage-actions";

function restoreFloatSize(key: string, fallback: number, min: number, max: number) {
  if (typeof window === "undefined") return fallback;
  try {
    const saved = Number(window.localStorage.getItem(key));
    return Number.isFinite(saved) && saved >= min && saved <= max ? saved : fallback;
  } catch {
    return fallback;
  }
}

function TabIcon({ kind, icon }: { kind: string; icon?: string | null }) {
  if (icon) return <TabItemIcon icon={icon} className="size-3.5 rounded-sm object-contain" />;
  if (kind === "chat") return <Users className="size-3.5" />;
  if (kind === "browser") return <Globe className="size-3.5" />;
  if (kind === "artifacts") return <Box className="size-3.5" />;
  if (kind === "app") return <Layers className="size-3.5" />;
  if (kind === "media") return <Film className="size-3.5" />;
  if (kind === "goal") return <Target className="size-3.5" />;
  if (kind === "database" || kind === "data") return <Database className="size-3.5" />;
  if (kind === "apps") return <LayoutGrid className="size-3.5" />;
  if (kind === "newtab") return <LayoutGrid className="size-3.5" />;
  if (kind === "terminal") return <TerminalIcon className="size-3.5" />;
  return <FileCode className="size-3.5" />;
}

export function SideStage({ visible = true, workFocused = false, onFocusToggle, onSplitChange, sideDock, onDockChange, primaryChat }: {
  visible?: boolean;
  workFocused?: boolean;
  onFocusToggle?: () => void;
  onSplitChange?: (enabled: boolean) => void;
  sideDock?: "left" | "right";
  onDockChange?: (dock: "left" | "right") => void;
  /** Optional route-owned lead conversation shown as a first-class Side Stage tab. */
  primaryChat?: ReactNode;
}) {
  const tabs = useWorkStore((s) => s.sideTabs);
  const codeActive = useWorkStore(s => s.activeApplication === "code");
  const codeProjectId = useWorkStore(s => s.activeCodeProjectId);
  const codeSessionId = useWorkStore(s => s.activeCodeSessionId);
  const codeChat = useWorkStore(s => s.chats.find(chat => chat.id === s.activeCodeSessionId) ?? null);
  const codeStreaming = useWorkStore(s => Boolean(s.activeCodeSessionId && s.streamingIds.includes(s.activeCodeSessionId)));
  const setCodeProject = useWorkStore(s => s.setActiveCodeProject);
  const [fullViewChatOpen, setFullViewChatOpen] = useState(false);
  const [fullViewChatWidth, setFullViewChatWidth] = useState(() => restoreFloatSize("agentsam.studio.codeFullViewChatWidth", 440, 320, 760));
  const [fullViewChatHeight, setFullViewChatHeight] = useState(() => restoreFloatSize("agentsam.studio.codeFullViewChatHeight", 520, 260, 820));
  const [splitCoworkerId, setSplitCoworkerId] = useState<string | null>(null);
  const [coworkerWidth, setCoworkerWidth] = useState(330);
  useEffect(() => {
    try {
      window.localStorage.setItem("agentsam.studio.codeFullViewChatWidth", String(fullViewChatWidth));
      window.localStorage.setItem("agentsam.studio.codeFullViewChatHeight", String(fullViewChatHeight));
    } catch { /* Float sizing remains available if storage is blocked. */ }
  }, [fullViewChatWidth, fullViewChatHeight]);
  const activeId = useWorkStore((s) => s.activeSideTabId);
  const [primaryChatSelected, setPrimaryChatSelected] = useState(Boolean(primaryChat));
  const tabStripRef = useRef<HTMLDivElement>(null);
  const previousActiveId = useRef(activeId);
  const setActiveSideTab = useWorkStore((s) => s.setActiveSideTab);
  const closeSideTab = useWorkStore((s) => s.closeSideTab);
  const openSideTab = useWorkStore((s) => s.openSideTab);
  const convertSideTab = useWorkStore((s) => s.convertSideTab);
  const setSideOpen = useWorkStore((s) => s.setSideOpen);
  const setSideComposerVisible = useWorkStore((s) => s.setSideComposerVisible);
  const reorderSideTab = useWorkStore((s) => s.reorderSideTab);
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [dropTargetTabId, setDropTargetTabId] = useState<string | null>(null);
  const confirmId = useWorkStore((s) => s.confirmDiscardId);
  const setConfirmDiscard = useWorkStore((s) => s.setConfirmDiscard);
  const keepSideChat = useWorkStore((s) => s.keepSideChat);
  const registry = useSideStageRegistry();
  const stages = registry.actions;
  const registered = (item: (typeof tabs)[number]) => item.kind !== 'plugin'
    || stages.some(stage => stage.pluginId === item.pluginId && stage.stageId === item.stageId);
  const removeTab = (item: (typeof tabs)[number]) => {
    if (item.kind === 'browser') {
      const invoke = getTauriInvoke();
      if (invoke) void invoke('embedded_browser_close', { sessionId: item.id }).catch(() => undefined);
    }
    closeSideTab(item.id);
  };
  // Account disabling and plugin uninstalling remove the visual entry, but
  // preserve cached tab state, draft text and conversations for re-enabling.
  const hasPrimaryChat = Boolean(primaryChat);
  const visibleTabs = (registry.loaded && !registry.error ? tabs.filter(registered) : tabs)
    .filter(item => !hasPrimaryChat || item.kind !== "design");
  const codeChatTabId = codeSessionId ? `primary-code-chat:${codeSessionId}` : null;
  const showingCodeChat = Boolean(codeActive && workFocused && codeChatTabId && activeId === codeChatTabId);
  const showingPrimaryChat = Boolean(hasPrimaryChat && primaryChatSelected);
  const selectedTab = showingPrimaryChat || showingCodeChat ? null : visibleTabs.find(item => item.id === activeId) ?? visibleTabs[0] ?? null;
  const tab = visible ? selectedTab : null;
  const selectedTabId = showingPrimaryChat ? "primary-canvas-chat" : showingCodeChat ? codeChatTabId : selectedTab?.id;
  useEffect(() => {
    const strip = tabStripRef.current;
    if (!strip || !selectedTabId) return;
    const selected = Array.from(strip.querySelectorAll<HTMLElement>("[data-side-tab-id]"))
      .find(item => item.dataset.sideTabId === selectedTabId);
    if (!selected) return;
    const viewport = strip.getBoundingClientRect();
    const bounds = selected.getBoundingClientRect();
    if (bounds.left < viewport.left) strip.scrollLeft += bounds.left - viewport.left;
    else if (bounds.right > viewport.right) strip.scrollLeft += bounds.right - viewport.right;
  }, [selectedTabId]);
  const splitCoworker = splitCoworkerId ? visibleTabs.find(item => item.id === splitCoworkerId && item.kind === 'chat') : null;
  const sideComposerVisible = Boolean(
    (workFocused && codeActive && codeSessionId && fullViewChatOpen && !showingCodeChat)
    || (visible && (showingPrimaryChat || showingCodeChat || (tab?.kind === 'files' && splitCoworker) || tab?.kind === 'chat')),
  );
  useEffect(() => {
    setSideComposerVisible(sideComposerVisible);
  }, [sideComposerVisible, setSideComposerVisible]);
  useEffect(() => () => setSideComposerVisible(false), [setSideComposerVisible]);
  const toggleCoworkerSplit = () => {
    if (splitCoworker) {
      setSplitCoworkerId(null);
      onSplitChange?.(false);
      return;
    }
    const existing = visibleTabs.find(item => item.kind === 'chat');
    const id = existing?.id || openSideTab('chat', { ephemeral: false });
    setSplitCoworkerId(id);
    // Opening a new co-worker normally selects its tab; leave Files mounted instead.
    if (tab) setActiveSideTab(tab.id);
    onSplitChange?.(true);
  };
  const handleTabDragStart = (event: ReactDragEvent<HTMLButtonElement>, id: string) => {
    if (visibleTabs.length < 2) { event.preventDefault(); return; }
    setDraggedTabId(id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", id);
  };
  const handleTabDrop = (event: ReactDragEvent<HTMLDivElement>, targetId: string) => {
    event.preventDefault();
    const sourceId = event.dataTransfer.getData("text/plain") || draggedTabId;
    if (sourceId && sourceId !== targetId) reorderSideTab(sourceId, targetId);
    setDraggedTabId(null);
    setDropTargetTabId(null);
  };

  // Persisted plugin tabs can outlive a registry migration. When an installed
  // app becomes a host-owned renderer, upgrade its old tab in place instead
  // of leaving the obsolete plugin workspace mounted forever.
  useEffect(() => {
    if (!registry.loaded || registry.error) return;
    const previous = useWorkStore.getState();
    let selectedId = previous.activeSideTabId;
    let converted = false;
    for (const item of tabs) {
      if (item.kind !== "plugin") continue;
      if (!useWorkStore.getState().sideTabs.some(candidate => candidate.id === item.id && candidate.kind === "plugin")) continue;
      const stage = stages.find(candidate =>
        candidate.pluginId === item.pluginId && candidate.stageId === item.stageId);
      if (stage?.renderer !== "builtin" || !stage.tabKind) continue;
      const kind = stage.tabKind as Parameters<typeof convertSideTab>[1];
      const liveTabs = useWorkStore.getState().sideTabs;
      const nativeAlreadyOpen = liveTabs.some(candidate =>
        candidate.id !== item.id && candidate.kind === kind);
      const convertedId = convertSideTab(item.id, kind, nativeAlreadyOpen ? undefined : {
        title: stage.label,
        icon: stage.icon,
        pluginId: undefined,
        stageId: undefined,
        url: kind === "design" ? "/admin/design-canvas/" : "",
        ephemeral: false,
      });
      converted = true;
      if (selectedId === item.id) selectedId = convertedId;
    }
    // Background registry hydration must not steal focus or reopen the panel.
    if (converted) useWorkStore.setState({ activeSideTabId: selectedId, sideOpen: previous.sideOpen });
  }, [registry.loaded, registry.error, stages, tabs, convertSideTab]);

  useEffect(() => {
    setPrimaryChatSelected(hasPrimaryChat);
    if (!hasPrimaryChat) return;
    window.dispatchEvent(new Event("agentsam:side-stage-primary-chat-selected"));
    const showPrimaryChat = () => {
      setPrimaryChatSelected(true);
      window.dispatchEvent(new Event("agentsam:side-stage-primary-chat-selected"));
    };
    window.addEventListener("agentsam:side-stage-show-primary-chat", showPrimaryChat);
    return () => window.removeEventListener("agentsam:side-stage-show-primary-chat", showPrimaryChat);
  }, [hasPrimaryChat]);

  useEffect(() => {
    if (previousActiveId.current !== activeId) {
      previousActiveId.current = activeId;
      setPrimaryChatSelected(false);
      window.dispatchEvent(new Event("agentsam:side-stage-tool-selected"));
    }
  }, [activeId]);

  useEffect(() => {
    if (showingPrimaryChat) return;
    if (codeActive && workFocused && codeChatTabId && activeId === codeChatTabId) return;
    if (!registry.loaded || registry.error || !visibleTabs.length) {
      if (hasPrimaryChat && !visibleTabs.length) setPrimaryChatSelected(true);
      return;
    }
    if (!visibleTabs.some(item => item.id === activeId))
      setActiveSideTab(visibleTabs[0].id);
  }, [registry.loaded, registry.error, visibleTabs, activeId, setActiveSideTab, codeActive, codeChatTabId, workFocused, showingPrimaryChat, hasPrimaryChat]);

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-col bg-background" data-qa-region="side-stage">
      <div data-desktop-stage-tabs="" className="flex h-12 items-center gap-1 border-b border-border px-2">
        <div className="flex shrink-0 items-center gap-0.5" data-side-stage-controls="">
          <IconAction type="button" variant="ghost" label="Close Side Stage"
            hint="Hide the current workspace panel" onClick={() => setSideOpen(false)}>
            {sideDock === "left" ? <PanelLeftClose className="size-4" /> : <PanelRightClose className="size-4" />}
          </IconAction>
          {onFocusToggle ? <IconAction type="button" variant="ghost"
            label={workFocused ? "Exit fullscreen" : "Enter fullscreen"}
            hint={workFocused ? "Restore the split workspace" : "Expand the editor and keep AgentSam available"}
            onClick={onFocusToggle}>
            {workFocused ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </IconAction> : null}
        </div>
        <div ref={tabStripRef} className="scrollbar-thin flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {primaryChat ? <button
            type="button"
            data-side-tab-id="primary-canvas-chat"
            aria-current={showingPrimaryChat ? "page" : undefined}
            onClick={() => {
              setPrimaryChatSelected(true);
              window.dispatchEvent(new Event("agentsam:side-stage-primary-chat-selected"));
            }}
            className={cn("flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] border px-2.5 text-xs transition-colors", showingPrimaryChat ? "border-border bg-muted/80 text-foreground shadow-sm" : "border-transparent bg-background/30 text-muted-foreground hover:border-border/60 hover:bg-muted/40")}
          ><Users className="size-3.5"/><span>AgentSam</span></button> : null}
          {codeActive && workFocused && codeChatTabId ? <button
            type="button"
            data-side-tab-id={codeChatTabId}
            aria-current={showingCodeChat ? "page" : undefined}
            onClick={() => setActiveSideTab(codeChatTabId)}
            className={cn("flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] border px-2.5 text-xs transition-colors", showingCodeChat ? "border-border bg-muted/80 text-foreground shadow-sm" : "border-transparent bg-background/30 text-muted-foreground hover:border-border/60 hover:bg-muted/40")}
          ><Users className="size-3.5"/><span>Chat</span></button> : null}
          {visibleTabs.map((item) => (
            <div
              key={item.id}
              data-side-tab-id={item.id}
              data-dragging={draggedTabId === item.id ? "true" : undefined}
              data-drop-target={dropTargetTabId === item.id ? "true" : undefined}
              onDragOver={(event) => {
                const sourceId = draggedTabId || event.dataTransfer.getData("text/plain");
                if (!sourceId || sourceId === item.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropTargetTabId(item.id);
              }}
              onDrop={(event) => handleTabDrop(event, item.id)}
              onDragLeave={(event) => {
                const related = event.relatedTarget;
                if (!(related instanceof Node) || !event.currentTarget.contains(related)) setDropTargetTabId(null);
              }}
              className={cn(
                "flex h-8 shrink-0 items-center rounded-[7px] border pl-2.5 backdrop-blur-md transition-colors",
                item.id === selectedTabId
                  ? "border-border bg-muted/80 text-foreground shadow-sm"
                  : "border-transparent bg-background/30 text-muted-foreground hover:border-border/60 hover:bg-muted/40",
                draggedTabId === item.id && "opacity-45",
                dropTargetTabId === item.id && "ring-1 ring-primary/70",
              )}
            >
              <button
                type="button"
                draggable={visibleTabs.length > 1}
                onDragStart={(event) => handleTabDragStart(event, item.id)}
                onDragEnd={() => { setDraggedTabId(null); setDropTargetTabId(null); }}
                onKeyDown={(event) => {
                  if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
                  const index = visibleTabs.findIndex((candidate) => candidate.id === item.id);
                  const target = visibleTabs[index + (event.key === "ArrowLeft" ? -1 : 1)];
                  if (!target) return;
                  event.preventDefault();
                  reorderSideTab(item.id, target.id);
                }}
                onClick={() => {
                  setPrimaryChatSelected(false);
                  window.dispatchEvent(new Event("agentsam:side-stage-tool-selected"));
                  setActiveSideTab(item.id);
                }}
                aria-current={item.id === selectedTabId ? "page" : undefined}
                aria-label={`Activate ${item.title} tab. Drag to reorder or use Alt plus arrow keys.`}
                title={`${item.title} · Drag to reorder · Alt + ←/→ to move`}
                className="group flex cursor-grab items-center gap-1.5 py-1 text-xs active:cursor-grabbing"
              >
                <GripVertical className="size-3 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-muted-foreground" aria-hidden="true" />
                <TabIcon kind={item.kind} icon={item.icon} />
                <span className="max-w-28 truncate" title={item.title}>{item.title}</span>
              </button>
              {item.kind === 'browser' && item.id === selectedTabId && <AnnotationToggle />}
              {(['design', 'data', 'files'] as string[]).includes(item.kind) && item.id === selectedTabId && <AnnotationToggle />}
              <IconAction
                type="button"
                variant="ghost"
                label={`Close ${item.title}`}
                hint={`Close ${item.title} Side Stage tab`}
                className="rounded-md p-1.5 hover:bg-background hover:text-foreground"
                onClick={() => removeTab(item)}
              >
                <X className="size-3" />
              </IconAction>
            </div>
          ))}
        </div>
        {/* Keep tool discovery and tab switching outside the scrollable tab list. */}
        <div className="flex shrink-0 items-center gap-0.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconAction type="button" variant="ghost" label="Add Side Stage tab" hint="Choose an available Side Stage tool">
                <Plus className="size-4" />
              </IconAction>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => { setPrimaryChatSelected(false); window.dispatchEvent(new Event("agentsam:side-stage-tool-selected")); openSideTab("newtab", { ephemeral: false }); setSideOpen(true); }}>
                <Plus className="size-3.5" />New tab
              </DropdownMenuItem>
              <div className="border-t border-border px-3 pb-1 pt-2 text-[11px] text-muted-foreground">Built-in tools</div>
              {!hasPrimaryChat ? <DropdownMenuItem onSelect={() => { setPrimaryChatSelected(false); window.dispatchEvent(new Event("agentsam:side-stage-tool-selected")); openSideTab("design", { ephemeral: false }); setSideOpen(true); }}>
                <Layers className="size-3.5" />PrimeTech
              </DropdownMenuItem> : null}
              {!registry.loaded && <div role="status" className="px-3 py-2 text-xs text-muted-foreground">Loading tools…</div>}
              {registry.loaded && !registry.error && stages.filter(stage => stage.renderer === 'builtin' && stage.tabKind !== 'design').map((stage) => (
                <DropdownMenuItem key={stage.id} onSelect={() => {
                  setPrimaryChatSelected(false);
                  window.dispatchEvent(new Event("agentsam:side-stage-tool-selected"));
                  openSideTab(stage.tabKind as Parameters<typeof openSideTab>[0], { title: stage.label, ephemeral: false });
                  setSideOpen(true);
                }}>
                  <StageIcon stage={stage} className="size-3.5" />{stage.label}
                </DropdownMenuItem>
              ))}
              <div className="border-t border-border px-3 pb-1 pt-2 text-[11px] text-muted-foreground">Installed additions</div>
              {!registry.loaded && <div role="status" className="px-3 py-2 text-xs text-muted-foreground">Loading additions…</div>}
              {registry.error && <DropdownMenuItem onSelect={() => { void reloadSideStageRegistry(); }}>Additions unavailable · Retry</DropdownMenuItem>}
              {registry.loaded && !registry.error && !stages.some(stage => stage.renderer !== 'builtin') &&
                <div role="status" className="px-3 py-2 text-xs text-muted-foreground">No installed additions</div>}
              {stages.filter(stage => stage.renderer !== 'builtin').map((stage) => {
                const Icon = {
                  target: Target, users: Users, globe: Globe, "file-code": FileCode,
                  box: Box, layers: Layers, layout: Layers, film: Film,
                  database: Database, "square-terminal": TerminalIcon,
                }[stage.icon] || Layers;
                return (
                  <DropdownMenuItem key={stage.id} onSelect={() => {
                    setPrimaryChatSelected(false);
                    window.dispatchEvent(new Event("agentsam:side-stage-tool-selected"));
                    openSideTab(stage.tabKind as Parameters<typeof openSideTab>[0], {
                      title: stage.label,
                      pluginId: stage.pluginId,
                      stageId: stage.stageId,
                      parentChatId: stage.tabKind === "goal"
                        ? useWorkStore.getState().activeChatId : null,
                      ephemeral: false,
                    });
                  }}>
                    {stage.iconUrl
                      ? <img className="size-3.5 object-contain" src={stage.iconUrl} alt="" />
                      : <Icon className="size-3.5" />}
                    {stage.label}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconAction type="button" variant="ghost" label="Side Stage options" hint="Move the panel or remove open tabs">
                <MoreHorizontal className="size-4" />
              </IconAction>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <div className="px-3 pb-1 pt-2 text-[11px] text-muted-foreground">Panel position</div>
              <DropdownMenuItem disabled={!onDockChange || sideDock === "left"} onSelect={() => onDockChange?.("left")}>
                <ArrowLeft className="mr-2 size-3.5" />Move Side Stage to left
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!onDockChange || sideDock === "right"} onSelect={() => onDockChange?.("right")}>
                <ArrowRight className="mr-2 size-3.5" />Move Side Stage to right
              </DropdownMenuItem>
              <div className="border-t border-border px-3 pb-1 pt-2 text-[11px] text-muted-foreground">Switch to tab</div>
              {primaryChat && !showingPrimaryChat ? <DropdownMenuItem onSelect={() => {
                setPrimaryChatSelected(true);
                window.dispatchEvent(new Event("agentsam:side-stage-primary-chat-selected"));
              }}><Users className="size-3.5" />AgentSam</DropdownMenuItem> : null}
              {codeActive && workFocused && codeChatTabId && !showingCodeChat ? <DropdownMenuItem onSelect={() => setActiveSideTab(codeChatTabId)}>
                <Users className="size-3.5" />Chat
              </DropdownMenuItem> : null}
              {visibleTabs.filter(item => item.id !== selectedTabId).map(item => (
                <DropdownMenuItem key={item.id} onSelect={() => {
                  setPrimaryChatSelected(false);
                  window.dispatchEvent(new Event("agentsam:side-stage-tool-selected"));
                  setActiveSideTab(item.id);
                }}>
                  <TabIcon kind={item.kind} icon={item.icon}/>{item.title}
                </DropdownMenuItem>
              ))}
              <div className="border-t border-border px-3 pb-1 pt-2 text-[11px] text-muted-foreground">Close tab</div>
              {visibleTabs.length ? visibleTabs.map(item => (
                <DropdownMenuItem key={item.id} onSelect={() => removeTab(item)}>
                  <X className="mr-2 size-3.5" />Remove {item.title}
                </DropdownMenuItem>
              )) : <div className="px-3 py-2 text-xs text-muted-foreground">No open tabs</div>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {tab?.kind === "files" && splitCoworker && <>
          <select className="hidden max-w-36 rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground lg:block"
            aria-label="Co-worker thread displayed beside the editor" value={splitCoworker.id}
            onChange={event=>setSplitCoworkerId(event.target.value)}>
            {visibleTabs.filter(item=>item.kind==='chat').map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
          <IconAction type="button" variant="ghost" className="hidden xl:inline-flex" label="Add another co-worker thread"
            hint="Start a separate co-worker beside the editor without closing Files"
            onClick={()=>{const fileTabId=tab.id;const id=openSideTab('chat',{ephemeral:false});setSplitCoworkerId(id);setActiveSideTab(fileTabId);}}>
            <Users className="size-4"/>
          </IconAction>
        </>}
        {tab?.kind === "media" && <IconAction
          type="button"
          variant="ghost"
          label="Open Media workspace"
          hint="Open Media in its dedicated workspace"
          onClick={() => window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/media" } }))}
        ><ExternalLink className="size-4" /></IconAction>}
      </div>

      <div className="min-h-0 flex-1" data-agentsam-annotation-scope="" data-annotation-scope-id="side-stage" data-side-stage-kind={showingPrimaryChat || showingCodeChat ? "primary-chat" : tab?.kind || "newtab"}>
        {showingPrimaryChat && primaryChat ? primaryChat : <>
        {showingCodeChat && codeChat && codeSessionId ? <div className="flex h-full min-h-0 flex-col" data-code-primary-chat="true">
          <div className="min-h-0 flex-1 overflow-y-auto"><MessageList messages={codeChat.messages} chatId={codeSessionId} streaming={codeStreaming} /></div>
          <div className="shrink-0 border-t border-border px-4 py-3"><Composer targetId={codeSessionId} targetKind="chat" workMode codeMode showWorkShortcuts={false} placeholder="Ask AgentSam…" /></div>
        </div> : null}
        {tab?.kind === "chat" ? <CoworkerChat tabId={tab.id} /> : null}
        {tab?.kind === "browser" ? <BrowserStage tab={tab} /> : null}
        {visibleTabs.filter(item => item.kind === "files").map(item => {
          const active = tab?.id === item.id;
          return <div key={item.id} hidden={!active} className="h-full min-h-0 min-w-0">
            <div className="flex h-full min-h-0 min-w-0">
              <div className="h-full min-h-0 min-w-0 flex-1"><FilesStage tab={item} active={active} projectId={codeActive ? codeProjectId : undefined} onProjectSelect={codeActive ? setCodeProject : undefined} codeMode={codeActive} onRequestFocus={() => { if (!codeActive && !workFocused) onFocusToggle?.(); }} /></div>
              {active && splitCoworker ? <>
                <SplitHandle axis="x" className="hidden xl:flex" label="Resize editor and co-worker"
                  onDrag={delta=>setCoworkerWidth(width=>Math.max(260,Math.min(520,width-delta)))}
                  onDoubleClick={()=>setCoworkerWidth(330)} />
                <aside className="hidden min-h-0 shrink-0 border-l border-border bg-background xl:block xl:w-[var(--coworker-width)] xl:basis-[var(--coworker-width)]"
                  style={{"--coworker-width":coworkerWidth+"px"} as CSSProperties} aria-label="Independent co-worker thread">
                  <CoworkerChat tabId={splitCoworker.id}/>
                </aside>
              </> : null}
            </div>
          </div>;
        })}
        {tab?.kind === "companion" ? <CompanionStage /> : null}
        {tab?.kind === "document-preview" ? <ConversationDocumentStage tab={tab} /> : null}
        {tab?.kind === "artifacts" ? <ArtifactsStage tab={tab} /> : null}
        {tab?.kind === "app" ? <AppPreviewStage tab={tab} /> : null}
        {tab?.kind === "design" ? (
          <CreativeWorkspaceStage tab={tab}
              onShowChat={onFocusToggle ? () => { if (workFocused) onFocusToggle(); } : undefined} />
        ) : null}
        {tab?.kind === "plugin" ? <PluginSideStage stage={stages.find(stage => stage.pluginId === tab.pluginId && stage.stageId === tab.stageId)} /> : null}
        {tab?.kind === "media" ? <MovieModeSurface workPane /> : null}
        {tab?.kind === "database" ? <DatabaseStage /> : null}
        {tab?.kind === "data" ? <DataArtifactStage tab={tab} /> : null}
        {tab?.kind === "apps" ? <AppLibraryStage /> : null}
        {tab?.kind === "newtab" ? <NewTabStage tab={tab} /> : null}
        {tab?.kind === "item" ? <ItemStage tab={tab} /> : null}
        {tab?.kind === "terminal" ? <TerminalPane variant="side" /> : null}
        {tab?.kind === "goal" ? <GoalEditor chatId={tab.parentChatId ?? undefined} /> : null}
        {visible && !tab ? <NewTabStage /> : null}
        </>}
      </div>

      {workFocused && codeActive && codeSessionId && !showingCodeChat ? (
        <div
          className="agentsam-fullview-chat"
          data-fullview-composer="true"
          style={{
            "--agentsam-fullview-chat-width": fullViewChatWidth + "px",
            "--agentsam-fullview-chat-height": fullViewChatHeight + "px",
          } as CSSProperties}
          data-full-view-chat={fullViewChatOpen ? "open" : "closed"}
          data-chat-collapsed={String(!fullViewChatOpen)}
        >
          <button
            type="button"
            className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-card px-3 text-left text-xs text-foreground hover:bg-muted/50"
            aria-label={fullViewChatOpen ? "Collapse conversation" : "Expand conversation"}
            aria-expanded={fullViewChatOpen}
            onClick={() => setFullViewChatOpen((value) => !value)}
          >
            <Users className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{codeChat?.title || "AgentSam"}</span>
            {fullViewChatOpen ? <Minimize2 className="size-4 shrink-0" /> : <Maximize2 className="size-4 shrink-0" />}
          </button>
          {fullViewChatOpen ? (
            <div className="min-h-0 flex-1 overflow-y-auto border-b border-border">
              <MessageList messages={codeChat?.messages ?? []} chatId={codeSessionId} streaming={codeStreaming} />
            </div>
          ) : null}
          <div className="shrink-0 border-t border-border p-2">
            <Composer targetId={codeSessionId} targetKind="chat" workMode codeMode showWorkShortcuts={false} placeholder="Ask AgentSam…" />
          </div>
          <SplitHandle
            axis="x"
            label="Resize AgentSam conversation width"
            min={320}
            max={760}
            value={fullViewChatWidth}
            className="agentsam-fullview-chat-resize-x"
            onDrag={(delta) => setFullViewChatWidth((width) => Math.max(320, Math.min(Math.min(760, window.innerWidth - 40), width - delta)))}
            onDoubleClick={() => setFullViewChatWidth(440)}
          />
          {fullViewChatOpen ? (
            <SplitHandle
              axis="y"
              label="Resize AgentSam conversation height"
              min={260}
              max={820}
              value={fullViewChatHeight}
              className="agentsam-fullview-chat-resize-y"
              onDrag={(delta) => setFullViewChatHeight((height) => Math.max(260, Math.min(Math.min(820, window.innerHeight - 112), height - delta)))}
              onDoubleClick={() => setFullViewChatHeight(520)}
            />
          ) : null}
        </div>
      ) : null}
      <Dialog open={visible && Boolean(confirmId)} onOpenChange={(open) => !open && setConfirmDiscard(null)}>
        <DialogContent>
          <DialogTitle>Close this co-worker?</DialogTitle>
          <DialogDescription>
            Save their thread as its own lead chat, or discard the side conversation.
          </DialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setConfirmDiscard(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                if (confirmId) keepSideChat(confirmId);
                setConfirmDiscard(null);
              }}
            >
              Save as chat
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                if (confirmId) closeSideTab(confirmId, true);
              }}
            >
              Discard
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function formatDatabaseAssistantContext(ctx: Record<string, unknown>): string {
  const lines = [
    "Database assistant context (selected surface only — do not invent other tenants or dump the whole DB):",
    `Provider: ${ctx.provider ?? "unknown"}`,
    `Source: ${ctx.sourceLabel ?? ctx.sourceId ?? "unknown"}`,
    `Engine: ${ctx.engine ?? "unknown"}`,
    `Table: ${ctx.selectedTable ?? "(none selected)"}`,
    `View: ${ctx.view ?? "unknown"}`,
    `Writable: ${ctx.writable ? "yes" : "no"}`,
    `Range: ${ctx.range ?? "n/a"}`,
    `Current error: ${ctx.currentError || "none"}`,
  ];
  if (typeof ctx.sqlDraft === "string" && ctx.sqlDraft.trim()) {
    lines.push(`SQL draft:\n${String(ctx.sqlDraft).slice(0, 2000)}`);
  }
  lines.push(
    "",
    "Help with this database context: explain schema/errors, draft SQL, or propose safe mutations. Never execute writes yourself — only propose.",
  );
  return lines.join("\n");
}

/** The mobile host owns the single global menu. Only contextual actions live here. */
export function MobileStageActions({ desktopHidden = false }: { desktopHidden?: boolean } = {}) {
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 900px)");
    const update = () => setMobile(query.matches);
    update(); query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const tabs = useWorkStore(s => s.sideTabs);
  const activeId = useWorkStore(s => s.activeSideTabId);
  const select = useWorkStore(s => s.setActiveSideTab);
  const open = useWorkStore(s => s.openSideTab);
  const returnToChat = useWorkStore(s => s.setWorkSurface);
  const keep = useWorkStore(s => s.keepSideChat);
  const registry = useSideStageRegistry();
  const available = registry.loaded && !registry.error ? tabs.filter(t => t.kind !== 'plugin' || registry.actions.some(a => a.pluginId === t.pluginId && a.stageId === t.stageId)) : tabs;
  const active = available.find(t => t.id === activeId) ?? available[0];
  if (desktopHidden && !mobile) return null;
  return <div className={cn("agentsam-mobile-header-action-pill", desktopHidden && "agentsam-global-mobile-stage-actions")} role="group" aria-label="Workspace actions">
    {active && ['browser','design','data','files'].includes(active.kind) ? <AnnotationToggle /> : null}
    <DropdownMenu>
      <DropdownMenuTrigger asChild><IconAction label="Workspace actions" hint="Switch workspace or save conversation"><MoreHorizontal size={22}/></IconAction></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => returnToChat('chat')}><ArrowLeft size={16}/> Return to chat</DropdownMenuItem>
        {active?.kind === 'chat' && active.messages.length > 0 ? <DropdownMenuItem onSelect={() => keep(active.id)}>Save as chat</DropdownMenuItem> : null}
        <DropdownMenuItem onSelect={() => open('newtab', { ephemeral: false })}><Plus size={16}/> Open a tool</DropdownMenuItem>
        {available.filter(t => t.id !== active?.id).map(t => <DropdownMenuItem key={t.id} onSelect={() => select(t.id)}><TabIcon kind={t.kind} icon={t.icon}/>{t.title}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}

function CoworkerChat({ tabId }: { tabId: string }) {
  const tab = useWorkStore((s) => s.sideTabs.find((t) => t.id === tabId));
  const keepSideChat = useWorkStore((s) => s.keepSideChat);
  const setDraft = useWorkStore((s) => s.setDraft);
  const chats = useWorkStore((s) => s.chats);
  const streaming = useWorkStore((s) => s.streamingIds.includes(tabId));
  const [databaseContext, setDatabaseContext] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    const apply = (detail: Record<string, unknown>) => {
      setDatabaseContext(detail);
      const existing = useWorkStore.getState().drafts[tabId] || "";
      if (!existing.trim()) {
        setDraft(tabId, formatDatabaseAssistantContext(detail));
      }
    };

    const pending = consumePendingDatabaseAssistantContext();
    if (pending) apply(pending);

    const onContext = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail;
      if (!detail || typeof detail !== "object") return;
      apply(detail);
    };
    window.addEventListener("agentsam:database-assistant-context", onContext);
    // PrimeTech guest: prompt + structured selection arrive as conversation context/draft.
    const applyCad = (detail: any) => {
      if (!detail?.prompt) return;
      const sel = detail.selection?.object ? ` [CAD selection: ${detail.selection.object.label} ${detail.selection.object.id}, project ${detail.selection.project_id} rev ${detail.selection.revision}, units in]` : "";
      const existing = useWorkStore.getState().drafts[tabId] || "";
      if (!existing.trim()) setDraft(tabId, `${detail.prompt}${sel}`);
    };
    const pendingCad = consumePendingCadAssistantContext();
    if (pendingCad) applyCad(pendingCad);
    const onCad = (e: Event) => applyCad((e as CustomEvent).detail);
    window.addEventListener("agentsam:cad-assistant-context", onCad);
    return () => { window.removeEventListener("agentsam:database-assistant-context", onContext); window.removeEventListener("agentsam:cad-assistant-context", onCad); };
  }, [setDraft, tabId]);

  if (!tab) return null;
  const parent = chats.find((t) => t.id === tab.parentChatId);
  const empty = tab.messages.length === 0;
  const hasResponse = tab.messages.some(message => message.role === "assistant");
  const statusLabel = streaming ? "Working" : hasResponse && tab.reportToLead ? "Returned to lead" : "Brief sent";

  return (
    <div className="agentsam-aux-chat flex h-full min-h-0 flex-col" data-aux-chat="">
      <div className="agentsam-aux-context">
        {parent ? <span className="truncate" title={parent.title}>{parent.title}</span> : null}
        {!empty || streaming ? <span className="inline-flex shrink-0 items-center gap-1.5" role="status" data-coworker-status={streaming ? "working" : hasResponse && tab.reportToLead ? "returned" : "ready"}>
          {streaming ? <LoaderCircle className="size-3 animate-spin" aria-hidden="true"/> : hasResponse && tab.reportToLead ? <CheckCircle2 className="size-3" aria-hidden="true"/> : null}
          {statusLabel}
        </span> : null}
        {!empty ? <Button type="button" size="sm" variant="ghost" className="agentsam-aux-save ml-auto h-8 shrink-0" onClick={() => keepSideChat(tab.id)}>Save as chat</Button> : null}
      </div>
      {databaseContext ? (
        <div className="mx-3 mt-3 rounded-xl border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Database:{" "}
          <span className="text-foreground">
            {String(databaseContext.sourceLabel || databaseContext.sourceId || "source")}
          </span>
          {databaseContext.selectedTable ? (
            <>
              {" · "}
              <span className="text-foreground">{String(databaseContext.selectedTable)}</span>
            </>
          ) : null}
          {databaseContext.currentError ? (
            <>
              {" · "}
              <span className="text-destructive">error present</span>
            </>
          ) : null}
        </div>
      ) : null}
      <AgentConversationSurface
        empty={empty}
        thread={<MessageList messages={tab.messages} chatId={parent?.id} runtimeSurfaceId={tab.id} streaming={streaming} />}
        emptyState={<div className="agentsam-aux-empty">What should we work on?</div>}
        composer={
          <Composer
            targetId={tab.id}
            targetKind="side"
            placeholder={databaseContext ? "Ask about this database…" : "Ask AgentSam"}
          />
        }
        composerClassName="agentsam-aux-composer-dock"
      />
    </div>
  );
}


function GoalEditor({ chatId }: { chatId?: string }) {
  const activeChatId = useWorkStore((s) => s.activeChatId);
  const id = chatId ?? activeChatId;
  const goal = useWorkStore((s) => s.goals[id]);
  const clearGoal = useWorkStore((s) => s.clearGoal);

  // Retired the browser-storage-only editor. A legacy chat goal remains readable
  // until the user deliberately imports it into the account-owned goal domain.
  return <GoalGuruHost legacyGoal={goal ? {
    title: goal.title, preview: goal.preview,
  } : null} onLegacyImported={() => clearGoal(id)} />;
}
