import { Fragment, useEffect, useRef, useState, type PointerEvent, type CSSProperties } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowLeftRight, Columns2, Folder, Maximize2, Minimize2, MoreHorizontal, Settings, Share, Users } from "lucide-react";
import { TerminalIcon } from "@/lib/icons/terminal-icon";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChatThread } from "@/components/workbench/thread";
import { SideStage } from "@/components/workbench/side-stage";
import { ChatsPanel } from "@/components/shell/studio-panels";
import { SplitHandle } from "@/components/shell/split-handle";
import { calculateChatDockResize } from "@/components/shell/chat-dock";
import { cn } from "@/lib/utils";
import { useWorkStore } from "@/lib/work/store";
import type { Chat } from "@inneranimalmedia/agentsam-local-shared";

function restorePaneDock(key: string): "left" | "right" {
  if (typeof window === "undefined") return "left";
  try { return window.localStorage.getItem(key) === "right" ? "right" : "left"; }
  catch { return "left"; }
}

function restorePaneWidth(key: string, fallback: number, min: number, max: number) {
  if (typeof window === "undefined") return fallback;
  try {
    const saved = Number(window.localStorage.getItem(key));
    return Number.isFinite(saved) && saved >= min && saved <= max ? saved : fallback;
  } catch { return fallback; }
}

export function ChatWorkspace({ chat }: { chat: Chat }) {
  const workProject = useWorkStore((s) => s.projects.find((project) => project.id === chat.workProjectId) ?? null);
  const sideOpen = useWorkStore((s) => s.sideOpen);
  const codeActive = useWorkStore((s) => s.activeApplication === "code");
  const codeChatAvailable = useWorkStore((s) => Boolean(s.activeCodeSessionId && s.chats.some((item) => item.id === s.activeCodeSessionId)));
  const sideTabs = useWorkStore((s) => s.sideTabs);
  const terminalOpen = useWorkStore((s) => s.terminalOpen);
  const setSideOpen = useWorkStore((s) => s.setSideOpen);
  const openSideTab = useWorkStore((s) => s.openSideTab);
  const renameChat = useWorkStore((s) => s.renameChat);
  const setActiveChat = useWorkStore((s) => s.setActiveChat);
  const toggleTerminal = useWorkStore((s) => s.toggleTerminal);
  const setSettingsOpen = useWorkStore((s) => s.setSettingsOpen);
  const [railW, setRailW] = useState(() => restorePaneWidth("agentsam.studio.railWidth", 288, 200, 420));
  const [sideW, setSideW] = useState(() => restorePaneWidth(
    "agentsam.studio.sideWidth",
    typeof window === "undefined" ? 480 : Math.round(window.innerWidth * 0.31),
    240,
    1100,
  ));
  const sideWRef = useRef(sideW);
  const dockChangedDuringDrag = useRef(false);
  const [chatDock, setChatDock] = useState<"left" | "right">(() => restorePaneDock("agentsam.studio.chatDock"));
  const [stageFull, setStageFull] = useState(false);
  const [fullViewChatOpen, setFullViewChatOpen] = useState(false);
  const [fullViewChatWidth, setFullViewChatWidth] = useState(() => restorePaneWidth("agentsam.studio.fullViewChatWidth", 440, 320, 760));
  const [fullViewChatHeight, setFullViewChatHeight] = useState(() => restorePaneWidth("agentsam.studio.fullViewChatHeight", 520, 260, 820));

  useEffect(() => {
    setActiveChat(chat.id);
  }, [chat.id, setActiveChat]);
  useEffect(() => {
    const exitFullscreenForEditor = () => setStageFull(false);
    window.addEventListener("agentsam:side-stage-exit-fullscreen", exitFullscreenForEditor);
    return () => window.removeEventListener("agentsam:side-stage-exit-fullscreen", exitFullscreenForEditor);
  }, []);
  useEffect(() => {
    try {
      window.localStorage.setItem("agentsam.studio.railWidth", String(railW));
      window.localStorage.setItem("agentsam.studio.sideWidth", String(sideW));
      window.localStorage.setItem("agentsam.studio.chatDock", chatDock);
      window.localStorage.setItem("agentsam.studio.fullViewChatWidth", String(fullViewChatWidth));
      window.localStorage.setItem("agentsam.studio.fullViewChatHeight", String(fullViewChatHeight));
    } catch { /* Preference persistence is optional; resizing must still work. */ }
  }, [railW, sideW, chatDock, fullViewChatWidth, fullViewChatHeight]);

  useEffect(() => { sideWRef.current = sideW; }, [sideW]);

  function lightPane(event: PointerEvent<HTMLElement>, on: boolean) {
    event.currentTarget.setAttribute("data-pane", on ? "hover" : "idle");
  }

  function toggleDual() {
    if (sideOpen) {
      setSideOpen(false);
      return;
    }
    if (sideTabs[0]) {
      setSideOpen(true);
      return;
    }
    openSideTab("chat");
  }

  async function share() {
    const markdown = [`# ${chat.title}`, "", ...chat.messages.map((m) => `**${m.role}**\n\n${m.content}`)].join(
      "\n\n",
    );
    try {
      await navigator.clipboard.writeText(markdown);
      toast("Chat copied");
    } catch {
      toast("Could not copy the chat");
    }
  }

  const floatingChat = stageFull && (!codeActive || !codeChatAvailable);
  const chatPane = (
    <div
      key="agent-chat-pane"
      hidden={stageFull && codeActive && codeChatAvailable}
      data-chat-floating={floatingChat ? "true" : undefined}
      data-chat-collapsed={floatingChat ? String(!fullViewChatOpen) : undefined}
      className={cn(
        floatingChat ? "agentsam-fullview-chat" : "studio-pane flex min-h-0 min-w-0 flex-1 flex-col",
      )}
      style={floatingChat ? {
        "--agentsam-fullview-chat-width": fullViewChatWidth + "px",
        "--agentsam-fullview-chat-height": fullViewChatHeight + "px",
      } as CSSProperties : undefined}
      onPointerEnter={(e) => lightPane(e, true)}
      onPointerLeave={(e) => lightPane(e, false)}
    >
      {floatingChat ? (
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-card px-3">
          <Users className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium">{chat.title || "AgentSam"}</span>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={fullViewChatOpen ? "Collapse conversation" : "Expand conversation"}
            aria-expanded={fullViewChatOpen}
            onClick={() => setFullViewChatOpen((open) => !open)}
          >
            {fullViewChatOpen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </Button>
        </div>
      ) : null}
      <div className={cn("agentsam-fullview-chat__content min-h-0 min-w-0", floatingChat && !fullViewChatOpen ? "flex-none" : "flex-1")}>
        <ChatThread />
      </div>
      {floatingChat ? (
        <>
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
        </>
      ) : null}
    </div>
  );
  const sidePane = sideOpen ? (
    <Fragment key="side-stage-pane">
      <button
        type="button"
        aria-label="Close side stage overlay"
        className={cn("fixed inset-0 bg-ink/60 md:hidden", stageFull ? "z-20" : "z-40")}
        onClick={() => setSideOpen(false)}
      />
      <aside
        className={cn(
          "studio-pane min-h-0 min-w-0 bg-background",
          "max-md:fixed max-md:inset-0",
          stageFull
            ? "absolute inset-0 z-0 h-full w-full max-w-none max-md:z-30"
            : "max-md:z-50 md:relative md:shrink-0 md:max-w-[calc(100%_-_clamp(360px,_36vw,_560px))] md:w-[var(--agentsam-side-stage-width)] md:basis-[var(--agentsam-side-stage-width)]",
        )}
        style={stageFull ? undefined : { "--agentsam-side-stage-width": sideW + "px" } as CSSProperties}
        onPointerEnter={(e) => lightPane(e, true)}
        onPointerLeave={(e) => lightPane(e, false)}
      >
        <SideStage
          workFocused={stageFull}
          onFocusToggle={() => setStageFull((focused) => !focused)}
          onSplitChange={(enabled) => {
            if (enabled) {
              const minPrimaryWidth = Math.max(360, Math.min(560, window.innerWidth * 0.36));
              const next = Math.min(640, Math.max(280, window.innerWidth - railW - minPrimaryWidth));
              sideWRef.current = next;
              setSideW(next);
            }
          }}
        />
      </aside>
    </Fragment>
  ) : null;
  const splitHandle = sideOpen ? (
    <SplitHandle
      key="chat-stage-split"
      axis="x"
      label="Resize side stage. Drag past the limit to move AgentSam chat to the other side"
      className="hidden md:flex"
      onDrag={(delta) => {
        const minPrimaryWidth = Math.max(360, Math.min(560, window.innerWidth * 0.36));
        const maxSideWidth = Math.max(240, Math.min(1100, window.innerWidth - railW - minPrimaryWidth));
        const next = calculateChatDockResize(chatDock, sideWRef.current, delta, maxSideWidth, dockChangedDuringDrag.current);
        if (next.docked) {
          dockChangedDuringDrag.current = true;
          setChatDock(next.dock);
        }
        sideWRef.current = next.width;
        setSideW(next.width);
      }}
      onDragEnd={() => { dockChangedDuringDrag.current = false; }}
      onDoubleClick={() => {
        const next = Math.max(240, Math.round(window.innerWidth * 0.31));
        sideWRef.current = next;
        setSideW(next);
      }}
    />
  ) : null;
  const workspacePanes = !sideOpen
    ? [chatPane]
    : stageFull
      ? [sidePane, chatPane]
      : chatDock === "left"
        ? [chatPane, splitHandle, sidePane]
        : [sidePane, splitHandle, chatPane];

  return (
    <div className="studio-workspace flex h-full min-h-0" data-qa-region="chat-workspace">
      <aside
        hidden={stageFull}
        className="studio-pane hidden h-full min-w-0 shrink-0 md:block"
        style={{ width: railW, flexBasis: railW }}
        onPointerEnter={(e) => lightPane(e, true)}
        onPointerLeave={(e) => lightPane(e, false)}
      >
        <ChatsPanel activeId={chat.id} showBrandFooter={false} />
      </aside>
      <SplitHandle
        axis="x"
        label="Resize chat list"
        className={cn("hidden md:flex", stageFull && "md:hidden")}
        onDrag={(d) => setRailW((w) => Math.min(420, Math.max(200, w + d)))}
        onDoubleClick={() => setRailW(288)}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-qa-region="chat-pane">
        <header className={cn("grid min-h-14 shrink-0 grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2 border-b border-border px-3 md:flex md:min-h-12 md:gap-1 md:px-2", stageFull && "hidden")} data-qa-region="work-header">
          <Button asChild size="icon" variant="ghost" className="size-11 text-foreground md:hidden md:size-8">
            {workProject ? (
              <Link to="/admin/projects/$projectId" params={{ projectId: workProject.id }} aria-label="Back to project">
                <ArrowLeft className="size-4" />
              </Link>
            ) : (
              <Link to="/admin/chats" aria-label="Back to chats">
                <ArrowLeft className="size-4" />
              </Link>
            )}
          </Button>
          {workProject ? (
            <Link
              to="/admin/projects/$projectId"
              params={{ projectId: workProject.id }}
              className="flex min-w-0 items-center justify-center gap-2 truncate rounded-lg px-2 text-[15px] font-semibold tracking-tight text-foreground md:mr-auto md:justify-start md:text-sm"
              aria-label={`Open project ${workProject.name}`}
            >
              <Folder className="size-[17px] shrink-0" />
              <span className="truncate">{workProject.name}</span>
            </Link>
          ) : (
            <input
              value={chat.title}
              onChange={(e) => renameChat(chat.id, e.target.value)}
              className="min-w-0 flex-1 bg-transparent px-2 text-sm font-medium tracking-tight outline-none"
              aria-label="Chat title"
            />
          )}
          <div className="flex items-center justify-end gap-1 md:ml-auto">
            <div className="hidden items-center gap-1 md:flex">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Copy chat" onClick={() => void share()}>
                    <Share className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Copy chat</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Open co-worker" onClick={() => openSideTab("chat")}>
                    <Users className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Co-worker</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon" variant={terminalOpen ? "secondary" : "ghost"} className="size-8" aria-label="Toggle CLI drawer" onClick={toggleTerminal}>
                    <TerminalIcon className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>CLI drawer</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
                    <Settings className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Settings</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon" variant={sideOpen ? "secondary" : "ghost"} className="size-8" aria-label="Toggle side stage" onClick={toggleDual}>
                    <Columns2 className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Side stage</TooltipContent>
              </Tooltip>
              {sideOpen ? <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon" variant="ghost" className="size-8" aria-label={chatDock === "left" ? "Move AgentSam chat to the right" : "Move AgentSam chat to the left"} onClick={() => setChatDock((dock) => dock === "left" ? "right" : "left")}>
                    <ArrowLeftRight className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Swap chat and stage</TooltipContent>
              </Tooltip> : null}
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="icon" variant="ghost" className="size-11 md:hidden" aria-label="More chat options">
                  <MoreHorizontal className="size-5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={8} className="min-w-56">
                <DropdownMenuItem className="min-h-11 gap-3" onSelect={() => void share()}><Share className="size-4"/>Copy chat</DropdownMenuItem>
                <DropdownMenuItem className="min-h-11 gap-3" onSelect={() => openSideTab("chat")}><Users className="size-4"/>Co-worker</DropdownMenuItem>
                <DropdownMenuItem className="min-h-11 gap-3" onSelect={toggleTerminal}><TerminalIcon className="size-4"/>CLI drawer</DropdownMenuItem>
                <DropdownMenuItem className="min-h-11 gap-3" onSelect={() => setSettingsOpen(true)}><Settings className="size-4"/>Settings</DropdownMenuItem>
                <DropdownMenuSeparator/>
                <DropdownMenuItem className="min-h-11 gap-3" onSelect={toggleDual}><Columns2 className="size-4"/>{sideOpen ? "Close side stage" : "Open side stage"}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <div className="studio-workspace relative flex min-h-0 min-w-0 flex-1" data-qa-region="workspace-panels">{workspacePanes}</div>
      </div>
    </div>
  );
}
