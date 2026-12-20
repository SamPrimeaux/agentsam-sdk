import { resolveLocalStudioHostOrigin, resolveAppRoutePath, LOCAL_STUDIO_APP_ID } from '../lib/app-authority.js';

/**
 * Structured "every credential was rejected" failure. Carries what was
 * rejected and a sign-in link, so any surface (CLI, ACP, desktop, web) can offer
 * a one-click re-login instead of an opaque 401. Never contains credential values.
 */
export function buildReauthFailure({ rejected = [], hostOrigin = '' } = {}) {
  // Everything comes from the app manifest (hosts[], routes['identity.login'],
  // routes['app.authenticated']); nothing here names a host or path.
  let loginUrl = null;
  try {
    hostOrigin = hostOrigin || resolveLocalStudioHostOrigin();
    const loginPath = resolveAppRoutePath(LOCAL_STUDIO_APP_ID, 'identity.login');
    const landing = resolveAppRoutePath(LOCAL_STUDIO_APP_ID, 'app.authenticated');
    if (hostOrigin && loginPath) {
      const url = new URL(loginPath, `${new URL(hostOrigin).origin}/`);
      if (landing) url.search = `?next=${landing}`;
      loginUrl = url.toString();
    }
  } catch { loginUrl = null; }
  const kinds = rejected.map((row) => row.kind).filter(Boolean);
  return Object.freeze({
    ok: false,
    code: 'reauthentication_required',
    rejected: Object.freeze(rejected.map((row) => Object.freeze({
      kind: row.kind || null, source: row.source || null, status: row.status ?? null,
    }))),
    host_origin: hostOrigin || null,
    login_url: loginUrl,
    login_command: 'agentsam login',
    message: `AgentSam rejected ${kinds.length ? kinds.join(' and ') : 'your credential'}. Sign in again: ${loginUrl || 'run `agentsam login`'}  (or run \`agentsam login\`).`,
  });
}

export function attachReauth(error, rejected, options = {}) {
  const reauth = buildReauthFailure({ rejected, ...options });
  error.reauth = reauth;
  error.code = error.code || reauth.code;
  return error;
}
