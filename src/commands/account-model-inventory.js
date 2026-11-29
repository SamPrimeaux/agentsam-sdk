import { resolveLocalStudioHostOrigin } from '../lib/app-authority.js';
import { resolveAccountAuthority } from '../lib/auth.js';

function clean(value) {
  return value == null ? '' : String(value).trim();
}

/**
 * Read the authenticated account's model inventory from the AgentSam SDK Worker.
 * Provider secrets stay in the account vault; only sanitized model metadata returns
 * to the local CLI.
 */
export async function getAccountModelInventory(options = {}) {
  let authority;
  try {
    authority = options.authority || await (options.resolveAuthority || resolveAccountAuthority)({
      home: options.home,
      env: options.env || process.env,
      explicit: options.explicit,
    });
  } catch {
    return { ok: false, available: false, error: 'account_authority_unavailable', status: 0 };
  }

  if (!authority?.value) {
    return {
      ok: false,
      available: false,
      error: clean(authority?.error || 'account_authority_unavailable'),
      status: 0,
      source: authority?.source || null,
    };
  }

  const origin = resolveLocalStudioHostOrigin({
    root: options.root,
    role: options.role || 'production',
    hostId: options.hostId,
  });
  const url = new URL('/api/llm/inventory', origin);
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Number(options.timeoutMs) : 30_000;
  const signal = options.signal || (
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined
  );

  try {
    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer ' + authority.value,
      },
      signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.ok === false) {
      return {
        ok: false,
        available: false,
        error: clean(payload?.error || ('http_' + response.status)),
        status: response.status,
        source: authority.source || null,
      };
    }
    return {
      ok: true,
      available: true,
      status: response.status,
      source: authority.source || null,
      inventory: payload,
    };
  } catch (error) {
    return {
      ok: false,
      available: false,
      error: error?.name === 'AbortError' ? 'account_inventory_timeout' : 'account_inventory_unreachable',
      status: 0,
      source: authority.source || null,
    };
  }
}
