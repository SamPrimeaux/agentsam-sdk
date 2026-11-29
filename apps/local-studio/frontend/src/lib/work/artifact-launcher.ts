import { useWorkStore } from "@/lib/work/store";
import { navigateApp } from "@/lib/work/navigate";
import { localArtifactTarget } from "@/lib/work/local-artifacts";
import type { WorkArtifact } from "@inneranimalmedia/agentsam-work/contracts";

export type ArtifactCreationKind = "docs" | "slides" | "sheets" | "design" | "data" | "whiteboard";

const CREATION_PROMPTS: Record<Exclude<ArtifactCreationKind, "design" | "whiteboard" | "slides" | "data">, string> = {
  docs: "Start a new document artifact. Ask me what the document needs to accomplish and who it is for, then help me create an editable document that can be saved to Artifacts.",
  sheets: "Start a new spreadsheet artifact. Ask what information I need to organize and which calculations matter, then help me build an editable workbook that can be saved to Artifacts.",
};

/** Launch the existing creative workspace, without opening a duplicate Side Stage. */
export function startArtifactCreation(kind: ArtifactCreationKind) {
  const work = useWorkStore.getState();
  work.setSideOpen(false);
  if (kind === "data") {
    navigateApp("/admin/artifacts?create=data");
    return;
  }
  if (kind === "design" || kind === "whiteboard" || kind === "slides") {
    navigateApp("/admin/canvas?host=" + kind + "&template=" + kind);
    return;
  }
  const chatId = work.startChat();
  work.setDraft(chatId, CREATION_PROMPTS[kind]);
  work.setActiveChat(chatId);
  navigateApp("/admin/chats/" + encodeURIComponent(chatId));
  return chatId;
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
