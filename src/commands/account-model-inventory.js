import { resolveAuthorizedLocalStudioOrigin } from '../lib/app-authority.js';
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

  let origin;
  try {
    origin = resolveAuthorizedLocalStudioOrigin({ ...options, sessionOrigin: authority.session?.host_origin });
  } catch (error) {
    return { ok: false, available: false, error: error.code || 'app_host_origin_invalid', status: error.status || 400, source: authority.source || null };
  }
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
      redirect: 'error',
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
        ...(clean(payload?.cloudflare_account_id) ? { account_id: clean(payload.cloudflare_account_id) } : {}),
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

/**
 * Resolve an account-owned model-provider key for an authenticated CLI turn.
 * The Worker decrypts the account's canonical Vault row and returns the value
 * over TLS for this process only. The SDK never persists this value locally.
 */
export async function getAccountProviderCredential(provider, options = {}) {
  const providerId = clean(provider).toLowerCase();
  if (!providerId) return { ok: false, error: 'provider_required', status: 0 };

  let authority;
  try {
    authority = options.authority || await (options.resolveAuthority || resolveAccountAuthority)({
      home: options.home,
      env: options.env || process.env,
      explicit: options.explicit,
    });
  } catch {
    return { ok: false, error: 'account_authority_unavailable', status: 0 };
  }
  if (!authority?.value) {
    return {
      ok: false,
      error: clean(authority?.error || 'account_authority_unavailable'),
      status: 0,
      source: authority?.source || null,
    };
  }

  let origin;
  try {
    origin = resolveAuthorizedLocalStudioOrigin({ ...options, sessionOrigin: authority.session?.host_origin });
  } catch (error) {
    return { ok: false, error: error.code || 'app_host_origin_invalid', status: error.status || 400, source: authority.source || null };
  }
  const url = new URL('/api/sdk/provider-credentials/resolve', origin);
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Number(options.timeoutMs) : 15_000;
  const signal = options.signal || (
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined
  );

  try {
    const response = await fetchImpl(url.toString(), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authority.value,
      },
      body: JSON.stringify({
        provider: providerId,
        ...(clean(options.credentialId) ? { credential_id: clean(options.credentialId) } : {}),
      }),
      redirect: 'error',
      signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.ok === false) {
      return {
        ok: false,
        error: clean(payload?.error || ('http_' + response.status)),
        status: response.status,
        source: authority.source || null,
        ...(clean(payload?.cloudflare_account_id) ? { account_id: clean(payload.cloudflare_account_id) } : {}),
      };
    }
    const value = clean(payload?.value);
    if (!value) return { ok: false, error: 'provider_credential_value_missing', status: response.status };
    return {
      ok: true,
      status: response.status,
      credential: {
        provider: providerId,
        configured: true,
        source: clean(payload?.source || 'account_vault'),
        value,
        credential_id: clean(payload?.credential_id) || null,
        ...(clean(payload?.selection) ? { selection: clean(payload.selection), connection_count: Number(payload.connection_count) || null } : {}),
        ...(clean(payload?.cloudflare_account_id) ? { account_id: clean(payload.cloudflare_account_id) } : {}),
      },
    };
  } catch (error) {
    return {
      ok: false,
      error: error?.name === 'AbortError' ? 'account_credential_timeout' : 'account_credential_unreachable',
      status: 0,
      source: authority.source || null,
    };
  }
}
