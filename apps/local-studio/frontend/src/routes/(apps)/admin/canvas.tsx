import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { CanvasEntryStage } from "@/components/workbench/canvas-entry-stage";
import { CreativeWorkspaceStage } from "@/components/workbench/creative-workspace-stage";
import { useWorkStore } from "@/lib/work/store";

type CanvasSearch = { canvas?: string; host?: string; site_id?: string; template?: string; library?: "sources"; workspace?: "creative" };
const identifier = /^[A-Za-z0-9_-]{1,160}$/;

export const Route = createFileRoute("/(apps)/admin/canvas")({
  validateSearch: (search: Record<string, unknown>): CanvasSearch => ({
    canvas: typeof search.canvas === "string" && identifier.test(search.canvas) ? search.canvas : undefined,
    host: typeof search.host === "string" && identifier.test(search.host) ? search.host : undefined,
    site_id: typeof search.site_id === "string" && identifier.test(search.site_id) ? search.site_id : undefined,
    template: typeof search.template === "string" && identifier.test(search.template) ? search.template : undefined,
    library: search.library === "sources" ? "sources" : undefined,
    workspace: search.workspace === "creative" ? "creative" : undefined,
  }),
  component: CanvasPage,
});

/** Full-stage presentation of the same Work resource and editor. */
function CanvasPage() {
  const search = Route.useSearch();
  const hydrated = useWorkStore(state => state.hydrated);
  const [tabId, setTabId] = useState<string | null>(null);
  const tab = useWorkStore(state => state.sideTabs.find(item => item.id === tabId));
  const initialized = useRef<string | null>(null);
  useEffect(() => {
    if (!hydrated) return;
    const query = new URLSearchParams();
    if (search.canvas) query.set("canvas", search.canvas);
    if (search.host) query.set("host", search.host);
    if (search.site_id) query.set("site_id", search.site_id);
    if (search.template) query.set("template", search.template);
    if (search.library) query.set("library", search.library);
    if (search.workspace) query.set("workspace", search.workspace);
    const target = query.toString();
    if (initialized.current === target) return;
    initialized.current = target;
    const work = useWorkStore.getState();
    const existing = work.sideTabs.find(item => item.kind === "design");
    const hasExplicitDocumentTarget = Boolean(search.canvas || search.host || search.site_id || search.template || search.workspace);
    const id = existing && !hasExplicitDocumentTarget
      ? existing.id
      : work.openSideTab("design", {
          title: "Canvas", ephemeral: false, parentChatId: work.activeChatId || null, url: "/canvas" + (query.size ? "?" + query : ""),
        }, "workspace");
    if (existing && !hasExplicitDocumentTarget) {
      work.setActiveSideTab(existing.id);
      work.setSideOpen(false);
    }
    setTabId(id);
  }, [hydrated, search]);
  return <div className="h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-background" data-design-workspace="canvas">
    {tab ? (search.site_id || (search.host && !["slides","design","code","system","whiteboard","data"].includes(search.host)) ? <CanvasEntryStage tab={tab} openSources={search.library === "sources"} /> : <CreativeWorkspaceStage tab={tab} />) : <div role="status" className="grid h-full place-items-center text-sm text-muted-foreground">Opening Canvas…</div>}
  </div>;
}
