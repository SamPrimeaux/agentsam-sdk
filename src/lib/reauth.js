import { resolveIamIssuer } from '../../packages/identity/src/contracts/auth-config.js';
import { resolveLocalStudioHostOrigin } from './app-authority.js';

/**
 * Structured "every credential was rejected" failure. Carries what was
 * rejected and a sign-in link, so any surface (CLI, ACP, desktop, web) can offer
 * a one-click re-login instead of an opaque 401. Never contains credential values.
 */
export function buildReauthFailure({ rejected = [], env = process.env, issuer = '', hostOrigin = '' } = {}) {
  // The AgentSam app host (Local Studio) owns the interactive login and returns the
  // user to /agentsam. Fall back to the platform issuer only when no host is known.
  let loginUrl = null;
  try {
    hostOrigin = hostOrigin || resolveLocalStudioHostOrigin();
    if (hostOrigin) {
      loginUrl = `${new URL('/auth/login', `${new URL(hostOrigin).origin}/`).toString()}?next=/agentsam`;
    }
  } catch { loginUrl = null; }
  if (!loginUrl) {
    try { loginUrl = new URL('/auth/login', `${resolveIamIssuer(env || {}, issuer)}/`).toString(); } catch { loginUrl = null; }
  }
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
