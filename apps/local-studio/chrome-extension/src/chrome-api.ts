export interface Tab { id?: number; windowId?: number; url?: string; title?: string; active?: boolean; status?: string; pendingUrl?: string }
export interface ChromeApi {
  identity: { getRedirectURL(path: string): string; launchWebAuthFlow(options: {url: string; interactive: boolean}): Promise<string | undefined> };
  storage: { session: {get(key: string): Promise<Record<string, unknown>>; set(values: Record<string, unknown>): Promise<void>; remove(key: string): Promise<void>} };
  tabs: { query(query: object): Promise<Tab[]>; get(id: number): Promise<Tab>; update(id: number, options: object): Promise<Tab>; create(options: object): Promise<Tab>; remove(id: number): Promise<void> };
  permissions: {contains(options: {origins: string[]}): Promise<boolean>; request(options: {origins: string[]}): Promise<boolean>; remove(options: {origins: string[]}): Promise<boolean>};
  scripting: {executeScript<T>(options: {target: {tabId: number}; func: (...args: any[]) => T; args: unknown[]}): Promise<Array<{result?: T}>>};
  sidePanel: {setPanelBehavior(options: {openPanelOnActionClick: boolean}): Promise<void>};
  runtime: {onInstalled: {addListener(listener: () => void): void}};
}
export const chromeApi = (globalThis as unknown as {chrome: ChromeApi}).chrome;
