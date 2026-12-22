import { useEffect, useState } from "react";
import { Plug, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { CONNECTION_FIX_EVENT, type ConnectionFixDetail } from "@/lib/work/connection-fix";
import { useWorkStore } from "@/lib/work/store";
import { WorkspaceGate } from "@/components/workbench/workspace-gate";

/**
 * Global host for fixable connection problems (Muse pattern): centered modal,
 * plain-English issue, one-click repair. Plugin reconnects go straight to
 * the registry's OAuth/setup URL; workspace problems embed the existing
 * WorkspaceGate reconnect flow. No dead-end errors, no settings redirect
 * as the only way out.
 */
export function ConnectionFixHost() {
  const [detail, setDetail] = useState<ConnectionFixDetail | null>(null);
  const projects = useWorkStore((s) => s.projects);
  const activeProjectId = useWorkStore((s) => s.activeProjectId);
  const project = projects.find((item) => item.id === activeProjectId) ?? null;

  useEffect(() => {
    const onFix = (event: Event) => {
      const next = (event as CustomEvent<ConnectionFixDetail>).detail;
      if (next?.title) setDetail(next);
    };
    window.addEventListener(CONNECTION_FIX_EVENT, onFix);
    return () => window.removeEventListener(CONNECTION_FIX_EVENT, onFix);
  }, []);

  if (!detail) return null;

  if (detail.kind === "workspace") {
    return (
      <WorkspaceGate
        project={project}
        force
        presentation="dialog"
        open
        onOpenChange={(open) => { if (!open) setDetail(null); }}
        application="code"
      />
    );
  }

  const repair = () => {
    if (detail.setupUrl) {
      // Same-origin OAuth/setup route from the account registry.
      window.location.assign(detail.setupUrl);
      return;
    }
    setDetail(null);
    window.dispatchEvent(new CustomEvent("agentsam:navigate", {
      detail: { to: "/admin/settings/integrations" },
    }));
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) setDetail(null); }}>
      <DialogContent className="work-connection-fix-dialog">
        <header className="work-workspace-gate__dialog-header">
          <div>
            <DialogTitle>{detail.title}</DialogTitle>
            <DialogDescription>{detail.description}</DialogDescription>
          </div>
          <DialogClose asChild>
            <button type="button" className="work-workspace-gate__dialog-close" aria-label="Close">
              <X size={17} aria-hidden="true" />
            </button>
          </DialogClose>
        </header>
        <div className="work-workspace-gate__actions">
          <Button type="button" onClick={repair}>
            <Plug className="size-3.5" />
            {detail.actionLabel || (detail.setupUrl ? "Reconnect" : "Open connection settings")}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setDetail(null)}>
            Not now
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
