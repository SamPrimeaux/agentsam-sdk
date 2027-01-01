import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useCallback } from "react";
import { workflowCreationSkill } from "@/lib/work/creation-skill";
import { useWorkStore } from "@/lib/work/store";

const Workflows = lazy(() => import("@inneranimalmedia/agentsam-design-canvas/app").then((module) => ({ default: module.WorkflowWorkspace })));
const identifier = /^[A-Za-z0-9_.-]{1,160}$/;

export const Route = createFileRoute("/(apps)/admin/workflows")({
  validateSearch: (search: Record<string, unknown>): { workflow?: string } => ({
    workflow: typeof search.workflow === "string" && identifier.test(search.workflow) ? search.workflow : undefined,
  }),
  component: WorkflowsPage,
});

function WorkflowsPage() {
  const { workflow } = Route.useSearch();
  const navigate = Route.useNavigate();
  const showWorkflow = useCallback((id: string | undefined) => {
    void navigate({ search: id ? { workflow: id } : {}, replace: true });
  }, [navigate]);
  return (
    <div className="h-full min-h-0">
      <Suspense fallback={<div role="status" className="grid h-full place-items-center text-sm text-muted-foreground">Opening Workflows…</div>}>
        <Workflows
          openWorkflowId={workflow}
          onOpenWorkflowIdChange={showWorkflow}
          onAsk={(title, comment) => {
            const store = useWorkStore.getState();
            store.setActiveApplication("agentsam");
            store.setWorkSurface("chat");
            const chatId = store.startChat();
            store.renameChat(chatId, title);
            store.setCreationDraft(chatId, workflowCreationSkill(title, comment, "discuss"));
            window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/agentsam" } }));
          }}
        />
      </Suspense>
    </div>
  );
}
