import { createFileRoute, Navigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { LocalStudioWorkPage } from "@/components/work/LocalStudioWorkPage";
import { DataArtifactStage } from "@/components/workbench/data-artifact-stage";
import { useWorkStore } from "@/lib/work/store";

export const Route = createFileRoute("/(apps)/admin/artifacts/")({
  component: ArtifactsRoute,
});

function ArtifactsRoute() {
  const create = useRouterState({ select: state => new URLSearchParams(state.location.searchStr).get("create") });
  return create === "data" ? <Navigate to="/admin/canvas" search={{ host: "data" }} replace /> : <LocalStudioWorkPage surface="artifacts" />;
}

function DataWorkspace() {
  const hydrated = useWorkStore(s => s.hydrated);
  const [tabId, setTabId] = useState<string | null>(null);
  const tab = useWorkStore(s => s.sideTabs.find(item => item.id === tabId));
  useEffect(() => {
    if (!hydrated) return;
    const work = useWorkStore.getState();
    const chatId = work.activeChatId || work.startChat();
    setTabId(work.openSideTab("data", { title: "Data", url: "/data?format=dashboard", parentChatId: chatId }, "workspace"));
  }, [hydrated]);
  return <div className="h-full min-h-0 min-w-0 overflow-hidden bg-background" data-data-workspace="true">
    {tab ? <DataArtifactStage tab={tab} /> : <div role="status" className="grid h-full place-items-center text-sm text-muted-foreground">Opening Data…</div>}
  </div>;
}
