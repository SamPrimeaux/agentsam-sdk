import { useWorkStore } from "@/lib/work/store";
import { navigateApp } from "@/lib/work/navigate";
import { localArtifactTarget } from "@/lib/work/local-artifacts";
import type { WorkArtifact } from "@inneranimalmedia/agentsam-work/contracts";

export type ArtifactCreationKind = "docs" | "slides" | "sheets" | "design" | "data" | "whiteboard";

/** Launch the existing creative workspace, without opening a duplicate Side Stage. */
export function startArtifactCreation(kind: ArtifactCreationKind) {
  const work = useWorkStore.getState();
  work.setSideOpen(false);
  if (kind === "data") {
    navigateApp("/admin/artifacts?create=data");
    return;
  }
  const workspace = kind === "docs" ? "document" : kind === "sheets" ? "spreadsheet" : kind;
  navigateApp("/admin/canvas?host=" + encodeURIComponent(workspace));
}

/** A single account-library opener for the full gallery, Side Stage and widgets. */
export function openLibraryArtifact(artifact: WorkArtifact) {
  const work = useWorkStore.getState();
  if (artifact.deleted) return;
  if (artifact.artifactType === "design-canvas" && artifact.providerId) {
    work.setSideOpen(false);
    navigateApp("/admin/canvas?canvas=" + encodeURIComponent(artifact.providerId));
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
