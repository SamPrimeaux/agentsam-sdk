/**
 * Cloudflare Access "External Evaluation" service.
 *
 * Access POSTs {token} (a JWT signed by the Zero Trust team) and expects {token}
 * back: an RS256 JWT {success, iat, exp, nonce} signed by the key published at
 * the keys path. Allow only an active owner of the account that owns the
 * configured machine. Everything else is denied; nothing is configured by default.
 */
import { createIssuerKeyManager } from '@inneranimalmedia/agentsam-identity/oauth/issuer-keys';
import appManifest from '../../agentsam.app.json' with { type: 'json' };
import { createHostedIssuerVaultStore } from './issuer-vault-store.js';

export const EVALUATE_PATH = '/api/access/evaluate';
export const KEYS_PATH = '/api/access/keys';
const MAX_BODY = 16384;

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const part = (s) => JSON.parse(new TextDecoder().decode(unb64url(s)));
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function verifyAccessToken(token, { teamDomain, fetchImpl = fetch, now = Math.floor(Date.now() / 1000) }) {
  const [h, p, s, extra] = String(token || '').split('.');
  if (!h || !p || !s || extra !== undefined) throw new Error('token_malformed');
  const header = part(h);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('token_algorithm');
  const res = await fetchImpl(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error('team_certs_unavailable');
  const jwk = (await res.json()).keys?.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('token_key_unknown');
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
  if (!await crypto.subtle.verify(algorithm, key, unb64url(s), enc.encode(`${h}.${p}`))) throw new Error('token_signature');
  const claims = part(p);
  if (!Number.isFinite(claims.exp) || claims.exp <= now) throw new Error('token_expired');
  if (typeof claims.nonce !== 'string' || !claims.nonce) throw new Error('token_nonce_missing');
  return claims;
}

export async function signDecision({ success, nonce }, { signingKey, activeKid }, now = Math.floor(Date.now() / 1000)) {
  const body = [{ alg: 'RS256', kid: activeKid, typ: 'JWT' }, { success, iat: now, exp: now + 60, nonce }]
    .map((v) => b64url(enc.encode(JSON.stringify(v)))).join('.');
  const sig = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, signingKey, enc.encode(body));
  return `${body}.${b64url(new Uint8Array(sig))}`;
}

export async function isMachineOwner(db, { email, routeHostname, ownerAccountId }) {
  const address = String(email || '').trim().toLowerCase();
  if (!address || !routeHostname || !ownerAccountId) return false;
  const row = await db.prepare(
    `SELECT 1 AS ok FROM terminal_connections c
       JOIN accounts a ON a.id = c.account_id AND a.status = 'active'
       JOIN account_memberships m ON m.account_id = c.account_id AND m.status = 'active' AND m.role = 'owner'
       JOIN auth_users u ON u.id = m.user_id
      WHERE c.route_hostname = ? AND c.account_id = ? AND c.is_active = 1 AND lower(u.email) = ? LIMIT 1`,
  ).bind(routeHostname, ownerAccountId, address).first();
  return Boolean(row);
}

async function hostedSigningKey(env, origin, config) {
  const store = await createHostedIssuerVaultStore(env.DB, {
    root: env.VAULT_MASTER_KEY, accountId: config.registrantAccountId,
    deploymentId: `${appManifest.id}:access-external-evaluation`, issuer: `${origin}${EVALUATE_PATH}`,
  });
  return createIssuerKeyManager({ issuer: `${origin}${EVALUATE_PATH}`, store }).resolve({ provisionIfMissing: true });
}

// The evaluator is an optional installation/deployment concern, never a portable APP default.
// No request data selects the team certificate URL, account or machine route.
export function deploymentConfig(env = {}, manifest = appManifest) {
  let access;
  try { access = JSON.parse(env.AGENTSAM_ACCESS_EXTERNAL_EVALUATION || 'null'); } catch { return null; }
  if (!access || typeof access !== 'object') return null;
  const dns = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
  const teamDomain = typeof access.team_domain === 'string' ? access.team_domain.trim().toLowerCase() : '';
  const machineRouteHostname = typeof access.machine_route_hostname === 'string' ? access.machine_route_hostname.trim().toLowerCase() : '';
  const ownerAccountId = typeof access.owner_account_id === 'string' ? access.owner_account_id.trim() : '';
  const registrantAccountId = manifest.integrations?.mcp?.oauth?.registrant_account_id;
  if (!dns.test(teamDomain) || !teamDomain.endsWith('.cloudflareaccess.com') ||
      !dns.test(machineRouteHostname) || !ownerAccountId || !registrantAccountId) return null;
  return { teamDomain, machineRouteHostname, ownerAccountId, registrantAccountId };
}

/** @returns Response for the two evaluation paths, otherwise null. */
export async function handleAccessExternalEvaluation(request, env, { config = deploymentConfig(env), signingKey = hostedSigningKey, fetchImpl } = {}) {
  const url = new URL(request.url);
  if (url.pathname !== EVALUATE_PATH && url.pathname !== KEYS_PATH) return null;
  if (!config) return json({ error: 'not_configured' }, 404);
  const method = url.pathname === KEYS_PATH ? 'GET' : 'POST';
  if (request.method !== method) return json({ error: 'method_not_allowed' }, 405);
  if (!env?.DB || !env.VAULT_MASTER_KEY) return json({ error: 'evaluator_unavailable' }, 503);
  try {
    if (url.pathname === KEYS_PATH) return json((await signingKey(env, url.origin, config)).publicJwks);
    let claims;
    try {
      const raw = await request.text();
      if (raw.length > MAX_BODY) throw new Error('body_too_large');
      claims = await verifyAccessToken(JSON.parse(raw).token, { teamDomain: config.teamDomain, fetchImpl });
    } catch (error) {
      console.warn(JSON.stringify({ event: 'access_evaluation_rejected', reason: String(error?.message || error).slice(0, 80) }));
      return json({ error: 'invalid_access_token' }, 403);
    }
    const success = await isMachineOwner(env.DB, { email: claims.identity?.email, routeHostname: config.machineRouteHostname, ownerAccountId: config.ownerAccountId });
    console.log(JSON.stringify({ event: 'access_evaluation', success }));
    return json({ token: await signDecision({ success, nonce: claims.nonce }, await signingKey(env, url.origin, config)) });
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_evaluation_failed', reason: String(error?.message || error).slice(0, 120) }));
    return json({ error: 'evaluator_unavailable' }, 503);
  }
}
