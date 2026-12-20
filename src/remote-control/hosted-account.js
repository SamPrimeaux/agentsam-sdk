/** Shared account-authenticated access to the hosted AgentSam (Local Studio) API. */
import { resolveAccountAuthority } from '../lib/auth.js';
import { usageError } from '../../packages/agentsam-errors/src/cli.js';

const clean = (value) => (value == null ? '' : String(value).trim());

export async function accountContext(opts = {}, command = 'agentsam') {
  const auth = await resolveAccountAuthority({});
  const origin = clean(opts.origin || auth?.session?.host_origin).replace(/\/$/, '');
  if (!auth?.value) throw usageError('account_login_required: run `agentsam login`', { command });
  if (!origin) throw usageError('host_not_selected: pass --origin https://<your-local-studio-host> or sign in with `agentsam login`', { command });
  return { token: auth.value, origin };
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
