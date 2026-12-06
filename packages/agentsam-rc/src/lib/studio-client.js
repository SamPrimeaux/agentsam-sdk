/** Talk to the selected AgentSam app host using the existing account authority. */
import { resolveAccountAuthority } from './auth.js';
import { resolveBridgeKey } from '../identity/auth-config.js';
import { resolveLocalStudioHostOrigin } from './app-authority.js';

export class StudioRequestError extends Error {
  constructor(message, status = 0, endpoint = null) {
    super(message);
    this.name = 'StudioRequestError';
    this.status = status;
    this.endpoint = endpoint;
  }
}

/**
 * Request an AgentSam host app-host route.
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
    hostOrigin = '', root, role = 'production', hostId, signal,
  } = options;

  let auth;
  if (authorityMode === 'bridge') {
    const value = resolveBridgeKey(env, options.bridgeKey || '');
    if (!value.startsWith('brk_')) {
      throw new StudioRequestError('An AgentSam service credential (brk_*) is required in AGENTSAM_BRIDGE_KEY.', 401, pathname);
    }
    auth = { value, kind: 'agentsam_service_credential', source: 'environment' };
  } else if (authorityMode === 'account') {
    auth = await authorityLoader({ env, home, signal });
  } else if (authorityMode === 'session') {
    auth = await authorityLoader({ env, home, browserSessionOnly: true, signal });
  } else {
    throw new StudioRequestError(`Unsupported Studio authority mode: ${authorityMode}`, 400, pathname);
  }

  const origin = String(hostOrigin || auth?.session?.host_origin || resolveLocalStudioHostOrigin({ root, role, hostId }) || '').trim().replace(/\/+$/, '');
  if (!auth?.value || !origin) {
    const message = authorityMode === 'session'
      ? 'You are not signed in to AgentSam. Run: agentsam login'
      : 'No AgentSam account authority is available. Run: agentsam login or configure AGENTSAM_API_KEY.';
    throw new StudioRequestError(message, 401, pathname);
  }

  const send = async (credential) => fetchImpl(new URL(pathname, `${origin}/`), {
    method,
    headers: {
      authorization: `Bearer ${credential}`,
      accept: 'application/json',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: signal || AbortSignal.timeout(15_000),
  });

  let response;
  try {
    response = await send(auth.value);
  } catch (error) {
    throw new StudioRequestError(`Could not reach AgentSam at ${origin}. (${error.message})`, 0, pathname);
  }

  // OAuth access tokens are short-lived. If a token is rejected before the
  // local expiry clock catches up, refresh once and retry with the new token.
  if (response.status === 401 && auth.kind === 'agentsam_browser_oauth' && auth.session?.refresh_token) {
    const refreshed = await authorityLoader({ env, home, signal, forceRefresh: true });
    if (refreshed?.value && refreshed.value !== auth.value) {
      auth = refreshed;
      try {
        response = await send(auth.value);
      } catch (error) {
        throw new StudioRequestError(`Could not reach AgentSam at ${origin}. (${error.message})`, 0, pathname);
      }
    }
  }

  const payload = await response.json().catch(() => null);
  if (response.status === 401) {
    const message = authorityMode === 'session'
      ? 'Your AgentSam browser session ended. Run: agentsam login'
      : 'AgentSam rejected this credential. Check its status and scopes with agentsam api-key list.';
    throw new StudioRequestError(message, 401, pathname);
  }
  if (!response.ok) {
    throw new StudioRequestError(payload?.error || `AgentSam answered ${response.status}.`, response.status, pathname);
  }
  return payload;
}
