import type { SideTab } from '@inneranimalmedia/agentsam-local-shared';

/** Presentation is stored on the existing tab, never on the active view. */
export function patchBrowserTabUi(tabs: SideTab[], tabId: string, patch: NonNullable<SideTab['browserUi']>): SideTab[] {
  return tabs.map(tab => tab.id === tabId && tab.kind === 'browser'
    ? { ...tab, browserUi: { ...tab.browserUi, ...patch } }
    : tab);
}
