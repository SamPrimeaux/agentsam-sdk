import type { Artifact, Chat } from "@inneranimalmedia/agentsam-local-shared";

/** Stable fallback for Zustand v5 selectors when a project has no file list. */
export const EMPTY_PROJECT_FILES: Artifact[] = [];

export type ProjectFilesState = {
  activeProjectId: string;
  projects: ReadonlyArray<{
    id: string;
    files?: Artifact[] | null;
  }>;
};

export function selectProjectFiles(
  state: ProjectFilesState,
  requestedProjectId?: string | null,
): Artifact[] {
  const selectedProjectId = requestedProjectId === undefined
    ? state.activeProjectId
    : requestedProjectId;

  if (!selectedProjectId) return EMPTY_PROJECT_FILES;
  return state.projects.find((project) => project.id === selectedProjectId)?.files ?? EMPTY_PROJECT_FILES;
}

export type ProjectTrailsState = {
  activeProjectId: string;
  chats: readonly Chat[];
};

export function selectProjectTrails(state: ProjectTrailsState): Chat[] {
  return state.chats.filter((chat) => chat.projectId === state.activeProjectId);
}
