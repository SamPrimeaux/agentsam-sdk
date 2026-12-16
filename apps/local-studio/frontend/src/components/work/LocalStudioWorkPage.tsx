import { canonicalStudioPath } from "../../../../shared/studio-admin-routes.mjs";
import { useEffect, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";

import { startArtifactCreation } from "@/lib/work/artifact-launcher";
import { isPackagedDesktop, listenDeepLinks } from "@/lib/desktop/tauri";
import { WorkProduct } from "@inneranimalmedia/agentsam-work/frontend";
import { ProjectComposerControls } from "./ProjectComposerControls";
import { Nav } from "@inneranimalmedia/agentsam-nav";
import { AutoRagWorkflowDialog } from "@inneranimalmedia/agentsam-workbench/knowledge";
import "@inneranimalmedia/agentsam-workbench/knowledge/autorag-workflow.css";
import { localStudioAutoRagHost } from "@/lib/knowledge/autorag-host";
import { getDesktopWorkspaceContext } from "@/lib/desktop/tauri";
import type { WorkSurfaceId } from "@inneranimalmedia/agentsam-work/contracts";
import "@inneranimalmedia/agentsam-work/theme.css";
import { readStoredNavCollapsed, writeStoredNavCollapsed, isWorkConnectionDeepLink, sharedLiveWorkHost } from "./work-host";
export function LocalStudioWorkPage({
  surface,
  projectId,
  ticketId,
  artifactView,
}: {
  surface: WorkSurfaceId;
  projectId?: string;
  ticketId?: string;
  artifactView?: 'all' | 'yours' | 'shared' | 'recent' | 'starred' | 'trash';
}) {
  const navigate = useNavigate();
  const artifactId = useRouterState({ select: state => new URLSearchParams(state.location.searchStr).get("artifact") });
  const host = sharedLiveWorkHost();
  const [navCollapsed, setNavCollapsed] = useState(() => readStoredNavCollapsed());

  useEffect(() => {
    if (!host) return;
    const openMailConnections = () => {
      void navigate({ to: "/settings/integrations" as never });
    };
    const openEmailOperations = () => {
      void navigate({ to: "/admin/operations" as never, search: { section: "email" } as never });
    };
    host.openMailConnections = openMailConnections;
    host.openEmailOperations = openEmailOperations;
    return () => {
      if (host.openMailConnections === openMailConnections) host.openMailConnections = undefined;
      if (host.openEmailOperations === openEmailOperations) host.openEmailOperations = undefined;
    };
  }, [host, navigate]);

  useEffect(() => {
    if (!isPackagedDesktop()) return;
    let dispose = () => {};
    let cancelled = false;
    void listenDeepLinks((value) => {
      if (!isWorkConnectionDeepLink(value)) return;
      window.dispatchEvent(new Event("agentsam:work-refresh"));
    })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else dispose = unlisten;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      dispose();
    };
  }, []);

  const [ragOpen, setRagOpen] = useState(false);
  const [ragRoot, setRagRoot] = useState('');
  const showAutoRag = surface === 'projects' || surface === 'project-detail';
  const openAutoRag = () => {
    void getDesktopWorkspaceContext().then(context => {
      setRagRoot(context?.default_cwd || '');
      setRagOpen(true);
    });
  };

  if (!host) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center text-sm text-muted-foreground">
        Loading Work…
      </div>
    );
  }

  return (
    <div className="local-studio-work-surface relative h-full min-h-0" data-work-host="live">

      <AutoRagWorkflowDialog open={ragOpen} root={ragRoot} host={localStudioAutoRagHost} onClose={() => setRagOpen(false)} />
      <WorkProduct
        presentation="embedded"
        host={host}
        surface={surface}
        artifactView={artifactView}
        artifactId={artifactId}
        onClearArtifactFocus={artifactId ? () => void navigate({ to: "/admin/library", search: {}, replace: true } as never) : undefined}
        onCreateArtifact={startArtifactCreation}
        projectId={projectId}
        ticketId={ticketId}
        navigationToggle={surface === "project-detail" ? <Nav.Trigger /> : undefined}
        composerControls={surface === "project-detail" ? <ProjectComposerControls /> : undefined}
        mediaLibraryHref="/media/files"
        headerActions={showAutoRag && isPackagedDesktop() ? <button type="button" className="aw-btn aw-knowledge-action" onClick={openAutoRag}>Knowledge</button> : undefined}
        knowledgeAction={showAutoRag && isPackagedDesktop() ? <button type="button" className="aw-btn aw-knowledge-action" onClick={openAutoRag}>Knowledge</button> : undefined}
        navCollapsed={navCollapsed}
        onNavCollapsedChange={(next) => {
          setNavCollapsed(next);
          writeStoredNavCollapsed(next);
        }}
        onNavigate={(href) => {
          const url = new URL(href, window.location.origin);
          const search = Object.fromEntries(url.searchParams.entries());
          const ownedPath = !isPackagedDesktop() && canonicalStudioPath(url.pathname);
          void navigate({
            to: (ownedPath || url.pathname) as never,
            search: search as never,
          });
        }}
      />
    </div>
  );
}
