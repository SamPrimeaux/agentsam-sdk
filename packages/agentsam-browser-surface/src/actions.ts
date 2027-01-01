/** Single wire contract for browser clients, the Worker, and browser tools.
 * Page content is untrusted data. This contract never permits remote code.
 * Authorization (session, account, tab, granted origin, sensitive fields) is
 * enforced by the dispatch host, not by successful parsing.
 */
export type BrowserAction =
  | { kind: 'navigate'; url: string }
  | { kind: 'read'; selector?: string }
  | { kind: 'screenshot' }
  | { kind: 'click'; selector: string }
  | { kind: 'type'; selector: string; value: string }
  | { kind: 'scroll'; deltaY: number; deltaX?: number }
  | { kind: 'select'; selector: string; value: string }
  | { kind: 'tabs'; operation: 'list' }
  | { kind: 'tabs'; operation: 'activate' | 'close'; targetTabId: string }
  | { kind: 'tabs'; operation: 'create'; url: string };

export type BrowserActionKind = BrowserAction['kind'];
export type BrowserActionRequest = {
  requestId: string;
  sessionId: string;
  tabId?: string;
  action: BrowserAction;
};

export type BrowserActionErrorCode =
  | 'invalid_action' | 'unauthorized' | 'origin_not_granted' | 'tab_not_found'
  | 'sensitive_field' | 'element_not_found' | 'unsupported' | 'offline'
  | 'busy' | 'cancelled' | 'timeout' | 'failed';

export type BrowserTab = { tabId: string; url?: string; title?: string; active: boolean };
export type BrowserActionData =
  | { kind: 'navigation'; url: string }
  | { kind: 'page'; url: string; title?: string; text: string }
  | { kind: 'screenshot'; mimeType: 'image/png' | 'image/jpeg'; base64: string }
  | { kind: 'tabs'; tabs: BrowserTab[] }
  | { kind: 'interaction'; performed: true };

export type BrowserActionResult =
  | { requestId: string; sessionId: string; tabId?: string; ok: true; result: BrowserActionData }
  | { requestId: string; sessionId: string; tabId?: string; ok: false; error: { code: BrowserActionErrorCode; message: string } };

export interface BrowserActionExecutor {
  execute(request: BrowserActionRequest, signal?: AbortSignal): Promise<BrowserActionResult>;
}

const bounded = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const id = (v: unknown): v is string => bounded(v, 128) && /^[A-Za-z0-9_.:-]+$/.test(v);
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: readonly string[]) => Object.keys(v).every(key => allowed.includes(key));
const delta = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 50000;

/** A transport-independent scheme/credential gate. Hosts must independently
 * verify the actual destination and permission at page access (including redirects).
 */
export function isBrowserNavigationUrl(value: unknown): value is string {
  if (!bounded(value, 4096) || value.trim() !== value || /\\/.test(value)) return false;
  try {
    const url = new URL(value);
    return /^https?:\/\//i.test(value) && (url.protocol === 'https:' || url.protocol === 'http:') &&
      !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

export function isBrowserAction(value: unknown): value is BrowserAction {
  if (!object(value)) return false;
  const { kind, selector, url } = value;
  switch (kind) {
    case 'navigate': return keys(value, ['kind','url']) && isBrowserNavigationUrl(url);
    case 'read': return keys(value, ['kind','selector']) && (selector === undefined || bounded(selector, 1024));
    case 'screenshot': return keys(value, ['kind']);
    case 'click': return keys(value, ['kind','selector']) && bounded(selector, 1024);
    case 'type': case 'select':
      return keys(value, ['kind','selector','value']) && bounded(selector, 1024) &&
        typeof value.value === 'string' && value.value.length <= 16384 && !value.value.includes('\u0000');
    case 'scroll': return keys(value, ['kind','deltaY','deltaX']) && delta(value.deltaY) &&
      (value.deltaX === undefined || delta(value.deltaX));
    case 'tabs':
      if (value.operation === 'list') return keys(value, ['kind','operation']);
      if (value.operation === 'activate' || value.operation === 'close') return keys(value, ['kind','operation','targetTabId']) && id(value.targetTabId);
      if (value.operation === 'create') return keys(value, ['kind','operation','url']) && isBrowserNavigationUrl(url);
      return false;
    default: return false;
  }
}

export function isBrowserActionRequest(value: unknown): value is BrowserActionRequest {
  return object(value) && keys(value, ['requestId','sessionId','tabId','action']) &&
    id(value.requestId) && id(value.sessionId) && isBrowserAction(value.action) &&
    (value.tabId === undefined ? value.action.kind === 'tabs' : id(value.tabId));
}

const ERROR_CODES = new Set<BrowserActionErrorCode>([
  'invalid_action','unauthorized','origin_not_granted','tab_not_found','sensitive_field',
  'element_not_found','unsupported','offline','busy','cancelled','timeout','failed',
]);

function isResultData(value: unknown): value is BrowserActionData {
  if (!object(value)) return false;
  switch (value.kind) {
    case 'navigation': return keys(value, ['kind','url']) && isBrowserNavigationUrl(value.url);
    case 'page': return keys(value, ['kind','url','title','text']) && isBrowserNavigationUrl(value.url) &&
      (value.title === undefined || typeof value.title === 'string' && value.title.length <= 1024) &&
      typeof value.text === 'string' && value.text.length <= 100000;
    case 'screenshot': return keys(value, ['kind','mimeType','base64']) &&
      (value.mimeType === 'image/png' || value.mimeType === 'image/jpeg') && typeof value.base64 === 'string' &&
      value.base64.length > 0 && value.base64.length <= 8_000_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(value.base64);
    case 'tabs': return keys(value, ['kind','tabs']) && Array.isArray(value.tabs) && value.tabs.length <= 200 &&
      value.tabs.every(tab => object(tab) && keys(tab, ['tabId','url','title','active']) && id(tab.tabId) &&
        typeof tab.active === 'boolean' && (tab.url === undefined || isBrowserNavigationUrl(tab.url)) &&
        (tab.title === undefined || typeof tab.title === 'string' && tab.title.length <= 1024));
    case 'interaction': return keys(value, ['kind','performed']) && value.performed === true;
    default: return false;
  }
}

export function isBrowserActionResult(value: unknown): value is BrowserActionResult {
  if (!object(value) || !id(value.requestId) || !id(value.sessionId) ||
    (value.tabId !== undefined && !id(value.tabId))) return false;
  if (value.ok === true) return keys(value, ['requestId','sessionId','tabId','ok','result']) && isResultData(value.result);
  return value.ok === false && keys(value, ['requestId','sessionId','tabId','ok','error']) &&
    object(value.error) && keys(value.error, ['code','message']) && ERROR_CODES.has(value.error.code as BrowserActionErrorCode) &&
    bounded(value.error.message, 1024);
}

export function browserResultMatches(request: BrowserActionRequest, result: BrowserActionResult): boolean {
  if (request.requestId !== result.requestId || request.sessionId !== result.sessionId ||
      request.tabId !== result.tabId) return false;
  if (!result.ok) return true;
  const kind = request.action.kind;
  return result.result.kind === (kind === 'navigate' ? 'navigation' : kind === 'read' ? 'page' :
    kind === 'screenshot' ? 'screenshot' : kind === 'tabs' ? 'tabs' : 'interaction');
}

/** Map the existing portable interaction vocabulary to the same wire actions.
 * Legacy back/forward/reload/submit are UI operations, not remotely exposed tools.
 */
export function interactionToAction(interaction: import('./index.js').BrowserInteraction): BrowserAction | null {
  const { kind, selector, value, deltaY } = interaction;
  const candidate = kind === 'click' ? { kind, selector } :
    kind === 'type' || kind === 'select' ? { kind, selector, value } :
    kind === 'scroll' ? { kind, deltaY } : null;
  return isBrowserAction(candidate) ? candidate : null;
}
