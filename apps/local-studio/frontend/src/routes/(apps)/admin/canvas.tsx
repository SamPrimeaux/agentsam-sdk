import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { CanvasConversation } from "@/components/workbench/canvas-conversation";
import { SplitHandle } from "@/components/shell/split-handle";
import { REVEAL_CANVAS_CHAT } from "../../../../agentsam/AnnotationHelper";
import { useWorkStore } from "@/lib/work/store";

const CanvasEntryStage = lazy(() => import("@/components/workbench/canvas-entry-stage").then(m => ({ default: m.CanvasEntryStage })));
const CreativeWorkspaceStage = lazy(() => import("@/components/workbench/creative-workspace-stage").then(m => ({ default: m.CreativeWorkspaceStage })));

type CanvasSearch = { canvas?: string; host?: string; site_id?: string; template?: string; library?: "sources"; workspace?: "creative"; view?: "workflows" | "automations" | "templates"; artboard?: string };
const referenceId = /^[a-z0-9-]+:[a-z0-9_./-]+\.html$/i;
const identifier = /^[A-Za-z0-9_-]{1,160}$/;

export const Route = createFileRoute("/(apps)/admin/canvas")({
  validateSearch: (search: Record<string, unknown>): CanvasSearch => ({
    canvas: typeof search.canvas === "string" && identifier.test(search.canvas) ? search.canvas : undefined,
    host: typeof search.host === "string" && identifier.test(search.host) ? search.host : undefined,
    site_id: typeof search.site_id === "string" && identifier.test(search.site_id) ? search.site_id : undefined,
    template: typeof search.template === "string" && identifier.test(search.template) ? search.template : undefined,
    library: search.library === "sources" ? "sources" : undefined,
    view: search.view === "workflows" || search.view === "automations" || search.view === "templates" ? search.view : undefined,
    artboard: typeof search.artboard === "string" && search.artboard.length <= 240 && referenceId.test(search.artboard) ? search.artboard : undefined,
    workspace: search.workspace === "creative" ? "creative" : undefined,
  }),
  component: CanvasPage,
});

/** Full-stage presentation of the same Work resource and editor. */
function CanvasPage() {
  const search = Route.useSearch();
  const hydrated = useWorkStore(state => state.hydrated);
  const sideOpen = useWorkStore(state => state.sideOpen);
  const [primaryChatVisible, setPrimaryChatVisible] = useState(false);
  const [compactViewport, setCompactViewport] = useState(false);
  const [targetTab, setTargetTab] = useState<{ id: string; target: string } | null>(null);
  const tab = useWorkStore(state => state.sideTabs.find(item => item.id === targetTab?.id));
  const initialized = useRef<string | null>(null);
  const layout = useRef<HTMLDivElement>(null);
  const [chatVisible, setChatVisible] = useState(false);
  const [chatMounted, setChatMounted] = useState(false);
  const [chatWidth, setChatWidth] = useState(360);
  useEffect(() => {
    const showPrimaryChat = () => setPrimaryChatVisible(true);
    const showToolTab = () => setPrimaryChatVisible(false);
    window.addEventListener("agentsam:side-stage-primary-chat-selected", showPrimaryChat);
    window.addEventListener("agentsam:side-stage-tool-selected", showToolTab);
    return () => {
      window.removeEventListener("agentsam:side-stage-primary-chat-selected", showPrimaryChat);
      window.removeEventListener("agentsam:side-stage-tool-selected", showToolTab);
    };
  }, []);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 900px)");
    const update = () => setCompactViewport(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const openChat = useCallback(() => {
    const work = useWorkStore.getState();
    if (!work.chats.some(chat => chat.id === work.activeChatId)) work.startChat();
    if (window.matchMedia("(max-width: 900px)").matches) {
      setChatMounted(true);
      setChatVisible(true);
      return;
    }
    setChatVisible(false);
    setPrimaryChatVisible(true);
    work.setSideOpen(true);
    window.dispatchEvent(new Event("agentsam:side-stage-show-primary-chat"));
  }, []);
  const closeChat = () => {
    setChatVisible(false);
    setPrimaryChatVisible(false);
    if (!window.matchMedia("(max-width: 900px)").matches) {
      useWorkStore.getState().setSideOpen(false);
    }
    requestAnimationFrame(() => layout.current?.querySelector<HTMLElement>('[aria-label="Show AgentSam chat"]')?.focus());
  };
  useEffect(() => {
    window.addEventListener(REVEAL_CANVAS_CHAT, openChat);
    return () => window.removeEventListener(REVEAL_CANVAS_CHAT, openChat);
  }, [openChat]);
  useEffect(() => {
    if (!hydrated) return;
    const query = new URLSearchParams();
    const legacyArtifact = /^#\/design\/([A-Za-z0-9_-]{1,160})$/.exec(window.location.hash)?.[1];
    const canvas = search.canvas || legacyArtifact;
    if (canvas) query.set("canvas", canvas);
    if (search.host) query.set("host", search.host);
    if (search.site_id) query.set("site_id", search.site_id);
    if (search.template) query.set("template", search.template);
    if (search.library) query.set("library", search.library);
    if (search.workspace) query.set("workspace", search.workspace);
    if (search.view) query.set("view", search.view);
    if (search.artboard) query.set("artboard", search.artboard);
    const target = query.toString();
    if (initialized.current === target) return;
    initialized.current = target;
    const work = useWorkStore.getState();
    const existing = work.sideTabs.find(item => item.kind === "design");
    const hasExplicitDocumentTarget = Boolean(canvas || search.host || search.site_id || search.template || search.workspace || search.view || search.artboard);
    const id = existing && !hasExplicitDocumentTarget
      ? existing.id
      : work.openSideTab("design", {
          title: "Canvas", ephemeral: false, parentChatId: work.activeChatId || null, url: "/canvas" + (query.size ? "?" + query : ""),
        }, "workspace");
    if (existing && !hasExplicitDocumentTarget) {
      work.setActiveSideTab(existing.id);
      work.setSideOpen(false);
    }
    setTargetTab({ id, target });
  }, [hydrated, search]);
  const creativeHosts = ["page", "document", "spreadsheet", "slides", "design", "code", "system", "whiteboard"];
  const otherCanvas = search.site_id || (search.host && !creativeHosts.includes(search.host));
  const showChat = compactViewport && chatVisible && !otherCanvas;
  const stageChatVisible = compactViewport ? showChat : sideOpen && primaryChatVisible;
  const toggleChat = () => {
    if (compactViewport ? showChat : sideOpen && primaryChatVisible) closeChat();
    else openChat();
  };
  return <div ref={layout} className="studio-canvas-layout" data-canvas-chat={showChat ? "visible" : "hidden"}
    style={{ "--studio-canvas-chat-width": chatWidth + "px" } as CSSProperties}>
    {chatMounted && <aside className="studio-canvas-chat" aria-label="AgentSam canvas chat" hidden={!showChat}>
      <CanvasConversation onClose={closeChat} />
    </aside>}
    {showChat && <SplitHandle className="studio-canvas-separator" label="Resize canvas chat" min={288} max={560} value={chatWidth}
      onDoubleClick={() => setChatWidth(360)}
      onDrag={delta => setChatWidth(width => {
        const available = layout.current?.clientWidth ?? 900;
        const max = Math.max(288, Math.min(560, Math.floor(available * .46)));
        return Math.max(288, Math.min(max, Math.min(width, max) + delta));
      })} />}
    <div className="studio-canvas-editor" data-design-workspace="canvas">
      <Suspense fallback={<div role="status" className="grid h-full min-h-[200px] place-items-center text-sm text-muted-foreground">Opening workspace…</div>}>
      {tab ? (otherCanvas
        ? <CanvasEntryStage tab={tab} openSources={search.library === "sources"} />
        : <CreativeWorkspaceStage key={targetTab?.target} tab={tab} chatVisible={stageChatVisible} onShowChat={openChat} onToggleChat={toggleChat} showStageChatToggle />)
        : <div role="status" className="grid h-full place-items-center text-sm text-muted-foreground">Opening Canvas…</div>}
      </Suspense>
    </div>
  </div>;
}
