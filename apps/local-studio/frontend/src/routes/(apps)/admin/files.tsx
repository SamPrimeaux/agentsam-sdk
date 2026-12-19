import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useWorkStore } from "@/lib/work/store";
import { FilesStage } from "@/components/workbench/deferred-surfaces";

export const Route = createFileRoute("/(apps)/admin/files")({
  validateSearch: (search: Record<string, unknown>) => ({
    project: typeof search.project === "string" ? search.project : undefined,
    file: typeof search.file === "string" ? search.file : undefined,
  }),
  component: FilesWorkspace,
});

/** Reuse the native IDE host as the main workspace, not a forced chat side tab. */
function FilesWorkspace() {
  const { project, file } = Route.useSearch();
  const hydrated = useWorkStore(s => s.hydrated);
  const [tabId, setTabId] = useState<string | null>(null);
  const tab = useWorkStore(s => s.sideTabs.find(item => item.id === tabId));
  useEffect(() => {
    if (!hydrated) return;
    const work = useWorkStore.getState();
    const target = work.projects.find(p => p.id === (project || work.activeProjectId));
    if (project && target) work.setActiveProject(target.id);
    const selected = target?.files.find(item => item.id === file);
    setTabId(work.openSideTab("files", { ephemeral: false, title: selected?.path || "Files", fileId: selected?.id || null, attachedResource: null }, "workspace"));
  }, [hydrated, project, file]);
  return <div className="h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-background" data-files-workspace="true">
    {tab ? <FilesStage tab={tab} /> : <div role="status" className="grid h-full place-items-center text-sm text-muted-foreground">Opening Files…</div>}
  </div>;
}
