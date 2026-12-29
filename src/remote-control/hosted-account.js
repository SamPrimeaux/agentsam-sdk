/** Shared account-authenticated access to the hosted AgentSam (Local Studio) API. */
import { resolveAccountAuthority } from '../lib/auth.js';
import { resolveAuthorizedLocalStudioOrigin } from '../lib/app-authority.js';
import { usageError } from '../../packages/agentsam-errors/src/cli.js';

const clean = (value) => (value == null ? '' : String(value).trim());

/**
 * Default hosted origin for account API-key authority.
 *
 * An API key carries no host of its own (unlike a Local Studio session, which
 * records the host that issued it), so key-only CLI use must not fail with
 * host_not_selected. Explicit --origin and a session's recorded host always
 * win; this default only fills the gap for the API-key lane.
 */
export const DEFAULT_HOSTED_ORIGIN = 'https://agentsam.inneranimalmedia.com';

const isApiKeyLane = (kind) => kind === 'agentsam_api_key' || kind === 'api_key';

/**
 * Resolve the hosted origin for one authority lane.
 * Order: explicit origin, then the session's recorded host, then the default
 * hosted origin when the credential is an account API key.
 * Returns { origin, origin_source } with origin '' when no host is known.
 */
export function resolveHostedOrigin(opts = {}, auth = null) {
  const explicit = clean(opts.origin).replace(/\/$/, '');
  const sessionHost = clean(auth?.session?.host_origin || opts.hostOrigin).replace(/\/$/, '');
  // Apply the same installation binding as the account model/credential lane.
  // An explicitly selected URL must never receive a different host's session.
  if (explicit && sessionHost) return {
    origin: resolveAuthorizedLocalStudioOrigin({ hostOrigin: explicit, sessionOrigin: sessionHost, env: {} }),
    origin_source: 'explicit',
  };
  if (explicit) return { origin: explicit, origin_source: 'explicit' };
  if (sessionHost) return { origin: sessionHost, origin_source: 'session' };
  if (isApiKeyLane(auth?.kind || opts.authKind)) {
    return { origin: DEFAULT_HOSTED_ORIGIN, origin_source: 'default_api_key' };
  }
  return { origin: '', origin_source: null };
}

export async function accountContext(opts = {}, command = 'agentsam') {
  const auth = await resolveAccountAuthority({ credentialRole: opts.credentialRole, home: opts.home });
  if (!auth?.value) throw usageError('account_login_required: run `agentsam login`', { command });
  const { origin, origin_source } = resolveHostedOrigin(opts, auth);
  if (!origin) throw usageError('host_not_selected: pass --origin https://<your-local-studio-host> or sign in with `agentsam login`', { command });
  return { token: auth.value, origin, origin_source, auth_kind: auth.kind || null };
}

export async function hostedRequest(ctx, pathname, { method = 'GET', body = undefined, fetchImpl = fetch } = {}) {
  const headers = { accept: 'application/json', authorization: `Bearer ${ctx.token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetchImpl(`${ctx.origin}${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.ok === false) {
    const error = new Error(`hosted_request_failed:${pathname}:${payload?.error || response.status}`);
    error.status = response.status;
    error.code = payload?.error || null;
    error.payload = payload;
    throw error;
  }
  return payload;
}
