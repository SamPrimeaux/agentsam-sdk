import { resolveIamIssuer } from '../../packages/identity/src/contracts/auth-config.js';

/**
 * Structured "every credential was rejected" failure. Carries what was
 * rejected and a sign-in link, so any surface (CLI, ACP, desktop, web) can offer
 * a one-click re-login instead of an opaque 401. Never contains credential values.
 */
export function buildReauthFailure({ rejected = [], env = process.env, issuer = '', hostOrigin = '' } = {}) {
  let base = '';
  try { base = resolveIamIssuer(env || {}, issuer); } catch { base = ''; }
  const loginUrl = base ? new URL('/auth/login', `${base}/`).toString() : null;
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
