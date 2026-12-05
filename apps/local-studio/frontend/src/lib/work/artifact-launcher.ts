import { useWorkStore } from "@/lib/work/store";
import { navigateApp } from "@/lib/work/navigate";
import { localArtifactTarget } from "@/lib/work/local-artifacts";
import type { WorkArtifact } from "@inneranimalmedia/agentsam-work/contracts";

export type ArtifactCreationKind = "docs" | "slides" | "sheets" | "design" | "data" | "whiteboard";

/** Open the type-specific creative editor beside the existing AgentSam conversation. */
export function openCreativeWorkspaceSideStage(url: string, title: string) {
  const work = useWorkStore.getState();
  work.setActiveApplication("agentsam");
  work.setWorkSurface("chat");
  work.openSideTab("design", {
    title,
    url,
    launchKey: crypto.randomUUID(),
    parentChatId: work.activeChatId,
    ephemeral: false,
  });
  window.dispatchEvent(new Event("agentsam:side-stage-exit-fullscreen"));
  navigateApp("/admin/agentsam");
}

/** Launch a new creative artifact in its matching Side Stage editor. */
export function startArtifactCreation(kind: ArtifactCreationKind) {
  if (kind === "data") {
    const work = useWorkStore.getState();
    work.setSideOpen(false);
    navigateApp("/admin/artifacts?create=data");
    return;
  }
  const workspace = kind === "docs" ? "document" : kind === "sheets" ? "spreadsheet" : kind;
  const title = kind === "docs" ? "New document"
    : kind === "sheets" ? "New spreadsheet"
      : kind === "slides" ? "New presentation"
        : kind === "whiteboard" ? "New whiteboard"
          : "Design Canvas";
  openCreativeWorkspaceSideStage("/admin/canvas?host=" + encodeURIComponent(workspace), title);
}

/** A single account-library opener for the full gallery, Side Stage and widgets. */
export function openLibraryArtifact(artifact: WorkArtifact) {
  const work = useWorkStore.getState();
  if (artifact.deleted) return;
  if (artifact.artifactType === "design-canvas" && artifact.providerId) {
    openCreativeWorkspaceSideStage("/admin/canvas?canvas=" + encodeURIComponent(artifact.providerId), artifact.name || "Creative Workspace");
    return;
  }
  if (artifact.source === "local" && artifact.id.startsWith("local:")) {
    const target = localArtifactTarget(artifact.id, work.projects);
    if (!target) return;
    work.setActiveProject(target.projectId);
    work.setSideOpen(false);
    navigateApp("/admin/files?project=" + encodeURIComponent(target.projectId) + "&file=" + encodeURIComponent(target.fileId));
    return;
  }
  work.setSideOpen(false);
  navigateApp("/admin/library?artifact=" + encodeURIComponent(artifact.id));
}
