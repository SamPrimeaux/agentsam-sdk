export type SideDock = "auto" | "left" | "right";

export function normalizeSideDock(value: unknown): SideDock {
  return value === "left" || value === "right" ? value : "auto";
}

/** Automatic placement is canonical-right; explicit user placement is preserved. */
export function resolveSideDock(value: SideDock): "left" | "right" {
  return value === "left" ? "left" : "right";
}

/** Move a tab to the source-relative side of its drop target without changing tab identity. */
export function reorderSideTabs<T extends { id: string }>(tabs: T[], id: string, targetId: string): T[] {
  if (!id || !targetId || id === targetId) return tabs;
  const from = tabs.findIndex((tab) => tab.id === id);
  const to = tabs.findIndex((tab) => tab.id === targetId);
  if (from < 0 || to < 0) return tabs;
  const next = [...tabs];
  const [moved] = next.splice(from, 1);
  if (!moved) return tabs;
  next.splice(to, 0, moved);
  return next;
}

/** Do not restore the heavyweight Creative Workspace as part of Studio boot.
 * Keep its tab and document identity; the user or agent can open it on demand. */
export function shouldRestoreSideStageOnStartup(
  sideOpen: boolean,
  tabs: Array<{ id: string; kind: string }>,
  activeTabId: string | null,
): boolean {
  if (!sideOpen) return false;
  const active = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  return active?.kind !== "design";
}


/** Keep the primary workspace usable and never expose impossible ARIA bounds. */
export function sideStageBounds(stageWidth: number, preferredMinimum: number) {
  const max = Math.max(0, Math.min(5120, Math.floor(stageWidth - Math.min(344, stageWidth * 0.42))));
  return { min: Math.min(preferredMinimum, max), max };
}

export function clampSideStageWidth(requested: number, bounds: { min: number; max: number }) {
  return Math.max(bounds.min, Math.min(bounds.max, requested));
}

export const SIDE_STAGE_DOCK_DRAG_TYPE = "application/x-agentsam-side-stage-dock";

export function sideDockAtPosition(clientX: number, left: number, width: number): "left" | "right" {
  return clientX < left + width / 2 ? "left" : "right";
}
