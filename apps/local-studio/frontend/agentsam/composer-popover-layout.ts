/** Geometry only: keep the picker inside the visible window (including iOS keyboard). */
export type ComposerPopoverPlacement = 'above' | 'below';

export function resolveComposerPopoverLayout({
  anchorTop,
  anchorBottom,
  visibleTop,
  visibleBottom,
  gap = 8,
  menuRows = 7,
  rowHeight = 36,
  chromeHeight = 80,
}: {
  anchorTop: number;
  anchorBottom: number;
  visibleTop: number;
  visibleBottom: number;
  gap?: number;
  menuRows?: number;
  rowHeight?: number;
  chromeHeight?: number;
}): { placement: ComposerPopoverPlacement; maxHeight: number } {
  const visibleHeight = Math.max(0, visibleBottom - visibleTop);
  const spaceAbove = Math.max(0, anchorTop - visibleTop - gap);
  const spaceBelow = Math.max(0, visibleBottom - anchorBottom - gap);
  // Open downward (attached under the composer) whenever there is room for a
  // full menu, as a centered welcome composer has. A docked composer has no
  // room below, so it opens upward.
  const rowBudget = Math.max(160, Math.max(1, menuRows) * Math.max(28, rowHeight) + Math.max(0, chromeHeight));
  const roomForMenu = Math.min(rowBudget, visibleHeight * 0.45);
  const placement = spaceBelow >= roomForMenu || spaceBelow > spaceAbove ? 'below' : 'above';
  const space = placement === 'above' ? spaceAbove : spaceBelow;
  return { placement, maxHeight: Math.max(0, Math.floor(Math.min(space, visibleHeight * 0.7, rowBudget))) };
}
