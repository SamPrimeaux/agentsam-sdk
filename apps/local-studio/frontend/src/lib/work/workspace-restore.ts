import type { Project } from "@inneranimalmedia/agentsam-local-shared";

/** Stable id historically used for the auto-booted Studio scratch seed. */
export const LEGACY_STARTER_PROJECT_ID = "project-studio";

/** Recognizes retired tutorial records for one-time persisted-state cleanup only. */
export function isLegacyTutorialProject(project: Project | null | undefined): boolean {
  if (!project || project.kind === "filesystem") return false;
  if (project.id === LEGACY_STARTER_PROJECT_ID) return true;

  const name = (project.name || "").toLowerCase();
  const description = (project.description || "").toLowerCase();
  if (name.includes("sample tutorial") || description.includes("sample") || description.includes("tutorial")) {
    return true;
  }

  const files = project.files || [];
  return files.length > 0 && files.every((file) => file.origin === "seed");
}

export function isAuthorizedHostProject(project: Project | null | undefined): boolean {
  return Boolean(
    project &&
      project.kind === "filesystem" &&
      project.workspaceRoot &&
      project.runtimeBaseUrl,
  );
}

/** Restore real projects only; legacy tutorial records are never eligible. */
export function pickRestoredProjectId(
  projects: Project[],
  preferredId: string | null | undefined,
): string {
  const available = projects.filter((project) => !isLegacyTutorialProject(project));
  if (preferredId && available.some((project) => project.id === preferredId)) return preferredId;
  const host = available.find((project) => isAuthorizedHostProject(project));
  return host?.id ?? available[0]?.id ?? "";
}

/** A file editor always requires a real, authorized filesystem connection. */
export function projectNeedsConnection(project: Project | null | undefined): boolean {
  return !isAuthorizedHostProject(project);
}
