/** @typedef {'workers'|'tunnels'|'machines'|'operations'} BuildView */
/** @typedef {'webhooks'|'email'} OperationsSection */
/** @typedef {{view: BuildView, worker?: string, tunnel?: string, section?: OperationsSection, connection?: 'cloudflare', result?: 'connected'|'account_selection_required'|'error'}} BuildSearch */

export const BUILD_VIEWS = Object.freeze([
  { id: 'workers', label: 'Workers', description: 'Inspect Worker scripts, deployments and observability.' },
  { id: 'tunnels', label: 'Tunnels', description: 'Inspect Cloudflare tunnels and connector health.' },
  { id: 'machines', label: 'Machines & Runtimes', description: 'Manage execution environments and their verified capabilities.' },
  { id: 'operations', label: 'Operations', description: 'Configure webhooks, email and inspect delivery activity.' },
]);

/**
 * URL selectors are presentation state, never resource authority. Resource
 * APIs independently validate the identifier and the authenticated grant.
 * @param {Record<string, unknown>} raw
 * @returns {BuildSearch}
 */
export function normalizeBuildSearch(raw) {
  /** @type {BuildView} */
  const view = raw.view === 'tunnels' || raw.view === 'machines' || raw.view === 'operations'
    ? raw.view : 'workers';
  /** @type {BuildSearch} */
  const search = { view };
  // A Worker can have a numeric script name; TanStack may parse it as a number.
  const worker = typeof raw.worker === 'string' || (typeof raw.worker === 'number' && Number.isSafeInteger(raw.worker) && raw.worker >= 0)
    ? String(raw.worker) : '';
  if (view === 'workers' && /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}$/.test(worker)) search.worker = worker;
  if (view === 'tunnels' && typeof raw.tunnel === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(raw.tunnel)) search.tunnel = raw.tunnel;
  if (view === 'operations') search.section = raw.section === 'email' ? 'email' : 'webhooks';
  if (raw.connection === 'cloudflare' && (raw.result === 'connected' || raw.result === 'account_selection_required' || raw.result === 'error')) {
    search.connection = 'cloudflare';
    search.result = raw.result;
  }
  return search;
}

/** @param {BuildView} view */
export function buildHref(view) {
  return '/admin/build?view=' + encodeURIComponent(view);
}
