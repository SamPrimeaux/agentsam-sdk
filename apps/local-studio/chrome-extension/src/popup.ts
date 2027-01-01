import { isBrowserNavigationUrl } from '../../../../packages/agentsam-browser-surface/src/actions.js';
import { readPageSelection } from './selection.js';

declare const chrome: {
  tabs: { query(query: object): Promise<Array<{id?: number; url?: string; title?: string}>> };
  scripting: { executeScript(options: {target: {tabId: number}; func: (origin: string) => string; args: [string]}): Promise<Array<{result?: string}>> };
};
const title = document.querySelector<HTMLElement>('#page-title')!;
const host = document.querySelector<HTMLElement>('#page-host')!;
const selection = document.querySelector<HTMLElement>('#selection')!;
const button = document.querySelector<HTMLButtonElement>('#share')!;
const status = document.querySelector<HTMLElement>('#status')!;
let page: {url: string; title: string; selection: string} | null = null;

async function readCurrentTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id === undefined || !isBrowserNavigationUrl(tab.url)) {
      title.textContent = 'This page can’t be shared';
      host.textContent = 'Open a regular website tab first.';
      return;
    }
    const address = new URL(tab.url);
    const [{result = ''} = {}] = await chrome.scripting.executeScript({
      target: {tabId: tab.id}, func: readPageSelection, args: [address.origin],
    });
    // Keep URL tokens out of the handoff and avoid credentials in deep links.
    page = {url: address.origin + address.pathname, title: (tab.title || '').slice(0, 300), selection: result.slice(0, 4000)};
    title.textContent = page.title || address.hostname;
    host.textContent = page.url;
    selection.hidden = !page.selection.trim();
    selection.textContent = page.selection;
    button.disabled = false;
  } catch {
    title.textContent = 'Can’t read this tab';
    host.textContent = 'Chrome restricts access to this page, or the page changed.';
  }
}
button.addEventListener('click', () => {
  if (!page) return;
  const params = new URLSearchParams({...page, request: crypto.randomUUID()});
  status.textContent = 'Opening AgentSam…';
  window.location.assign('agentsamstudio://chrome/share?' + params.toString());
});
void readCurrentTab();
