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
  syntheticId?: string | null,
): boolean {
  if (!sideOpen) return false;
  if (activeTabId && activeTabId === syntheticId) return true;
  const active = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  return active?.kind !== "design";
}

/** Size against the actual shared stage, not the window or a persisted desktop width.
 * On configuration routes, reserve space for the settings navigation and fields
 * before allocating extra width to the assistant. The fullscreen control still
 * allows any tool to claim the entire stage deliberately. */
export function resolveSideStageBounds(
  containerWidth: number,
  preferredSideMinimum: number,
  primaryTarget = 344,
): { min: number; max: number } {
  const available = Math.max(0, Math.floor(containerWidth) - 12);
  const primaryFloor = primaryTarget > 344 ? 480 : 332;
  const min = Math.min(preferredSideMinimum, Math.max(0, available - primaryFloor));
  return { min, max: Math.max(min, available - primaryTarget) };
}

/** Repair stale persisted selection without discarding an existing tab or the
 * route-owned Code chat (which is not stored as a SideTab). */
export function resolveRestoredSideTabId(
  tabs: Array<{ id: string }>,
  preferredId: string | null | undefined,
  syntheticId?: string | null,
): string | null {
  if (preferredId && (preferredId === syntheticId || tabs.some(tab => tab.id === preferredId))) return preferredId;
  return tabs[0]?.id ?? null;
}

/** When closing the active tab, prefer its right neighbor, then its left. */
export function selectSideTabAfterClose(
  tabs: Array<{ id: string }>,
  activeId: string | null,
  removedId: string,
): string | null {
  if (activeId !== removedId) return activeId;
  const index = tabs.findIndex(tab => tab.id === removedId);
  return index < 0 ? resolveRestoredSideTabId(tabs, null) : tabs[index + 1]?.id ?? tabs[index - 1]?.id ?? null;
}
