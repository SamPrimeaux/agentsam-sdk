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
import { resolveRcHostAuthority } from './rc-host-authority.js';
import { createHostedIssuerVaultStore } from './issuer-vault-store.js';

export const EVALUATE_PATH = '/api/access/evaluate';
export const KEYS_PATH = '/api/access/keys';
const MAX_BODY = 16384;

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const part = (s) => JSON.parse(new TextDecoder().decode(unb64url(s)));
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function verifyAccessToken(token, { teamDomain, audience, fetchImpl = fetch, now = Math.floor(Date.now() / 1000) }) {
  const [h, p, s, extra] = String(token || '').split('.');
  if (!h || !p || !s || extra !== undefined) throw new Error('token_malformed');
  const header = part(h);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('token_algorithm');
  const res = await fetchImpl(`https://${teamDomain}/cdn-cgi/access/certs`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error('team_certs_unavailable');
  const jwk = (await res.json()).keys?.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('token_key_unknown');
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
  if (!await crypto.subtle.verify(algorithm, key, unb64url(s), enc.encode(`${h}.${p}`))) throw new Error('token_signature');
  const claims = part(p);
  if (!Number.isFinite(claims.exp) || claims.exp <= now) throw new Error('token_expired');
  // A team signature alone does not identify the protected application.
  if (claims.iss !== `https://${teamDomain}` || !audience ||
      !(Array.isArray(claims.aud) ? claims.aud : [claims.aud]).includes(audience)) throw new Error('token_context');
  if (claims.nbf != null && (!Number.isFinite(claims.nbf) || claims.nbf > now)) throw new Error('token_not_yet_valid');
  if (typeof claims.nonce !== 'string' || !claims.nonce) throw new Error('token_nonce_missing');
  return claims;
}

export async function signDecision({ success, nonce }, { signingKey, activeKid }, now = Math.floor(Date.now() / 1000)) {
  const body = [{ alg: 'RS256', kid: activeKid, typ: 'JWT' }, { success, iat: now, exp: now + 60, nonce }]
    .map((v) => b64url(enc.encode(JSON.stringify(v)))).join('.');
  const sig = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, signingKey, enc.encode(body));
  return `${body}.${b64url(new Uint8Array(sig))}`;
}

export async function isMachineOwner(db, { email, connectionId, routeHostname, ownerAccountId, applicationId }) {
  const address = String(email || '').trim().toLowerCase();
  if (!address || !connectionId || !routeHostname || !ownerAccountId || !applicationId) return false;
  const row = await db.prepare(
    `SELECT 1 AS ok FROM terminal_connections c
       JOIN accounts a ON a.id = c.account_id AND a.status = 'active'
       JOIN account_memberships m ON m.account_id = c.account_id AND m.status = 'active' AND m.role = 'owner'
       JOIN auth_users u ON u.id = m.user_id
      WHERE c.id = ? AND c.route_hostname = ? AND c.account_id = ? AND c.access_application_id = ?
        AND c.is_active = 1 AND u.is_verified = 1 AND lower(u.email) = ? LIMIT 1`,
  ).bind(connectionId, routeHostname, ownerAccountId, applicationId, address).first();
  return Boolean(row);
}

async function hostedSigningKey(env, origin, config) {
  const store = await createHostedIssuerVaultStore(env.DB, {
    root: env.VAULT_MASTER_KEY, accountId: config.registrantAccountId,
    deploymentId: `${appManifest.id}:access-external-evaluation`, issuer: `${origin}${EVALUATE_PATH}`,
  });
  return createIssuerKeyManager({ issuer: `${origin}${EVALUATE_PATH}`, store }).resolve({ provisionIfMissing: true });
}

// Platform-owned OAuth resource metadata explicitly binds the evaluator to ONE
// registered connection. Neither a caller nor an account-editable connection
// metadata field can select the team, application or signing namespace.
export async function deploymentConfig(db, origin, manifest = appManifest) {
  if (!manifest.hosts?.some(host => host.origin === origin && host.role === 'production')) return null;
  const integration = manifest.integrations?.mcp;
  const authority = await resolveRcHostAuthority(db, {
    origin, resource: origin + manifest.routes?.['mcp.endpoint']?.path, pluginKey: integration?.plugin_key,
  });
  const access = authority?.metadata?.access_external_evaluation;
  const dns = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
  const teamDomain = typeof access?.team_domain === 'string' ? access.team_domain.trim().toLowerCase() : '';
  const audience = typeof access?.audience === 'string' ? access.audience.trim() : '';
  const registrantAccountId = integration?.oauth?.registrant_account_id;
  if (access?.enabled !== true || !dns.test(teamDomain) || !teamDomain.endsWith('.cloudflareaccess.com')
      || !audience || !access.connection_id || !access.access_application_id || !registrantAccountId) return null;
  // Account and hostname are obtained from the registered connection, not
  // copied into app or deployment settings. Require the verified application ID.
  const row = await db.prepare(
    `SELECT c.id, c.account_id, c.route_hostname, c.access_application_id
       FROM terminal_connections c
       JOIN accounts a ON a.id = c.account_id AND a.status = 'active'
      WHERE c.id = ? AND c.access_application_id = ? AND c.is_active = 1
        AND c.cloudflare_account_id IS NOT NULL`,
  ).bind(access.connection_id, access.access_application_id).first();
  if (!row || !row.account_id || !dns.test(row.route_hostname || '')) return null;
  return { teamDomain, audience, connectionId: row.id, machineRouteHostname: row.route_hostname,
    ownerAccountId: row.account_id, applicationId: row.access_application_id, registrantAccountId };
}

/** @returns Response for the two evaluation paths, otherwise null. */
export async function handleAccessExternalEvaluation(request, env, { config, signingKey = hostedSigningKey, fetchImpl } = {}) {
  const url = new URL(request.url);
  if (url.pathname !== EVALUATE_PATH && url.pathname !== KEYS_PATH) return null;
  const method = url.pathname === KEYS_PATH ? 'GET' : 'POST';
  if (request.method !== method) return json({ error: 'method_not_allowed' }, 405);
  if (!env?.DB || !env.VAULT_MASTER_KEY) return json({ error: 'evaluator_unavailable' }, 503);
  try {
    config = config === undefined ? await deploymentConfig(env.DB, url.origin) : config;
    if (!config) return json({ error: 'not_configured' }, 404);
    if (url.pathname === KEYS_PATH) return json((await signingKey(env, url.origin, config)).publicJwks);
    let claims;
    try {
      const raw = await request.text();
      if (raw.length > MAX_BODY) throw new Error('body_too_large');
      claims = await verifyAccessToken(JSON.parse(raw).token, { teamDomain: config.teamDomain, audience: config.audience, fetchImpl });
    } catch (error) {
      console.warn(JSON.stringify({ event: 'access_evaluation_rejected', reason: String(error?.message || error).slice(0, 80) }));
      return json({ error: 'invalid_access_token' }, 403);
    }
    const success = await isMachineOwner(env.DB, { email: claims.identity?.email, connectionId: config.connectionId, routeHostname: config.machineRouteHostname, ownerAccountId: config.ownerAccountId, applicationId: config.applicationId });
    console.log(JSON.stringify({ event: 'access_evaluation', success }));
    return json({ token: await signDecision({ success, nonce: claims.nonce }, await signingKey(env, url.origin, config)) });
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_evaluation_failed', reason: String(error?.message || error).slice(0, 120) }));
    return json({ error: 'evaluator_unavailable' }, 503);
  }
}
