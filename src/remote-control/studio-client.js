/** Talk to the selected AgentSam app host using the existing account authority. */
import { resolveAccountAuthority } from '../lib/auth.js';
import { resolveProviderCredential } from '../lib/provider-credentials.js';
import { resolveLocalStudioHostOrigin } from '../lib/app-authority.js';
import { attachReauth } from './reauth.js';

export class StudioRequestError extends Error {
  constructor(message, status = 0, endpoint = null) {
    super(message);
    this.name = 'StudioRequestError';
    this.status = status;
    this.endpoint = endpoint;
  }
}

/**
 * Request a Local Studio app-host route.
 *
 * `session` is for interactive account administration (e.g. minting/revoking
 * credentials); `account` accepts AGENTSAM_API_KEY first, then browser OAuth;
 * `bridge` accepts only a brk_* AGENTSAM_BRIDGE_KEY. No new env names or
 * alternate identity store are introduced.
 */
export async function studioRequest(pathname, options = {}) {
  const {
    method = 'GET', body, fetchImpl = fetch, env = process.env, home,
    authorityLoader = resolveAccountAuthority, authorityMode = 'session',
    hostOrigin = '', root, role = 'production', hostId, signal, accountId,
  } = options;

  let auth;
  if (authorityMode === 'bridge') {
    const credential = options.bridgeKey ? { value: options.bridgeKey, source: 'explicit' } : resolveProviderCredential('agentsam:service', { ...options, env, home });
    const value = credential.value || '';
    if (!value.startsWith('brk_')) {
      throw new StudioRequestError('An AgentSam service credential (brk_*) is required in AGENTSAM_BRIDGE_KEY.', 401, pathname);
    }
    auth = { value, kind: 'agentsam_service_credential', source: credential.source || null };
  } else if (authorityMode === 'account' || authorityMode === 'api-key') {
    auth = await authorityLoader({ env, home, signal, ...(authorityMode === 'api-key' ? { credentialRole: 'api-key' } : {}) });
  } else if (authorityMode === 'session') {
    auth = await authorityLoader({ env, home, browserSessionOnly: true, signal });
  } else {
    throw new StudioRequestError(`Unsupported Studio authority mode: ${authorityMode}`, 400, pathname);
  }

  const origin = String(hostOrigin || auth?.session?.host_origin || resolveLocalStudioHostOrigin({ root, role, hostId, env }) || '').trim().replace(/\/+$/, '');
  if (!auth?.value || !origin) {
    const message = authorityMode === 'session'
      ? 'You are not signed in to AgentSam. Run: agentsam login'
      : 'No AgentSam account authority is available. Run: agentsam login or configure AGENTSAM_API_KEY.';
    throw new StudioRequestError(message, 401, pathname);
  }

  // Never forward a host-bound session (or any credential via an absolute path)
  // to a different installation. Only a deliberate new login can change hosts.
  const target = new URL(pathname, `${origin}/`);
  const expectedOrigin = new URL(origin).origin;
  if (target.origin !== expectedOrigin || (auth.session?.host_origin && new URL(auth.session.host_origin).origin !== expectedOrigin)) {
    throw new StudioRequestError('AgentSam account session belongs to a different installation. Sign in to the selected host.', 403, pathname);
  }
  let response;
  try {
    response = await fetchImpl(target, {
      method,
      headers: {
        authorization: `Bearer ${auth.value}`,
        accept: 'application/json',
        ...(accountId ? { 'x-agentsam-account': accountId } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: signal || AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const cause = error?.cause?.code || error?.cause?.message || '';
    const detail = [error?.name === 'TimeoutError' ? 'timeout' : 'network request failed', cause].filter(Boolean).join(': ').replaceAll(auth.value, '[redacted]');
    const unreachable = new StudioRequestError(`Could not reach AgentSam at ${origin}. (${detail})`, 0, pathname);
    unreachable.transport = true;
    unreachable.cause = error;
    throw unreachable;
  }

  const payload = await response.json().catch(() => null);
  if (response.status === 401 && !options._refreshed && authorityMode !== 'bridge'
    && (auth?.kind === 'agentsam_browser_oauth' || auth?.kind === 'agentsam_local_studio_session')) {
    // Revoked/rotated token: refresh the stored session once, then retry the request.
    const fresh = await authorityLoader({ env, home, signal, forceRefresh: true, ...(authorityMode === 'session' ? { browserSessionOnly: true } : {}) }).catch(() => null);
    if (fresh?.value && fresh.value !== auth.value) {
      return studioRequest(pathname, { ...options, authorityLoader: async () => fresh, _refreshed: true });
    }
  }
  if (response.status === 401) {
    const via = auth?.source ? ` (credential source: ${auth.source}${auth.kind ? `/${auth.kind}` : ''})` : '';
    const message = authorityMode === 'session'
      ? `Your AgentSam browser session ended${via}. Run: agentsam login`
      : `AgentSam rejected this credential${via}. Run agentsam auth inspect for the selected source, then agentsam api-key list for status/scopes. Do not rotate a machine credential for a CLI auth failure.`;
    const error = new StudioRequestError(message, 401, pathname);
    error.credentialSource = auth?.source || null;
    error.credentialKind = auth?.kind || null;
    attachReauth(error, [{ kind: auth?.kind, source: auth?.source, status: 401 }], { env, hostOrigin: origin });
    error.message = `${error.message} ${error.reauth.message}`;
    throw error;
  }
  if (!response.ok) {
    const error = new StudioRequestError(payload?.error || `AgentSam answered ${response.status}.`, response.status, pathname);
    if (typeof payload?.error === 'string') error.code = payload.error;
    if (payload && typeof payload === 'object') error.payload = payload;
    throw error;
  }
  return payload;
}
