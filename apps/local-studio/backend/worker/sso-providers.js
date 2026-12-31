/** Account-scoped SSO trust extends the existing OAuth provider registry and Vault. */
import { discoverSsoIssuer, normalizeSsoDomain, publicHttps } from '@inneranimalmedia/agentsam-identity/oauth/sso';

const eligible = `p.is_enabled = 1 AND t.verified_at IS NOT NULL
  AND ((t.token_auth_method = 'none' AND t.public_client = 1 AND COALESCE(p.vault_client_secret_id,'') = '')
    OR (t.public_client = 0 AND s.id IS NOT NULL AND s.service_name = 'identity_sso' AND s.is_active = 1 AND (s.expires_at IS NULL OR s.expires_at > unixepoch())))`;
const joins = `FROM identity_sso_trust t
  JOIN oauth_providers p ON p.id = t.provider_id
  LEFT JOIN user_secrets s ON s.id = p.vault_client_secret_id AND s.account_id = t.account_id
  JOIN accounts a ON a.id = t.account_id AND a.status = 'active'`;
const parseScopes = value => {
  try { const s = JSON.parse(value || '[]'); return Array.isArray(s) ? s.filter(x => typeof x === 'string') : []; }
  catch { return []; }
};
const response = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });

export function createSsoProviders(env, decryptSecret, { origin, selfFetch } = {}) {
  return {
    async list() {
      // Migration missing or DB unavailable must never expose legacy rows.
      try {
        const { results } = await env.DB.prepare(`SELECT p.id, p.display_name ${joins} WHERE ${eligible} ORDER BY p.display_name`).all();
        return (results || []).map(row => ({ id: row.id, label: row.display_name }));
      } catch { return []; }
    },
    async load(id) {
      try {
        const row = await env.DB.prepare(`SELECT p.client_id, p.auth_url, p.token_url, p.user_info_url, p.scopes, p.redirect_uris,
          t.issuer, t.jwks_uri, t.domain, t.token_auth_method, t.account_id,
          s.id AS secret_id, s.secret_name, s.service_name, s.secret_value_encrypted, s.metadata_json
          ${joins} WHERE p.id = ? AND ${eligible}`).bind(id).first();
        if (!row) return null;
        return { clientId: row.client_id, clientSecret: row.secret_id ? await decryptSecret(env, {
          id: row.secret_id, account_id: row.account_id, secret_name: row.secret_name,
          service_name: row.service_name, secret_value_encrypted: row.secret_value_encrypted, metadata_json: row.metadata_json,
        }, row.account_id) : null, authUrl: row.auth_url, tokenUrl: row.token_url, userInfoUrl: row.user_info_url,
          issuer: row.issuer, jwksUri: row.jwks_uri, domain: row.domain, tokenAuthMethod: row.token_auth_method,
          scopes: parseScopes(row.scopes), redirectUri: parseScopes(row.redirect_uris)[0],
          ...(selfFetch && new URL(row.issuer).origin === origin ? { fetch: selfFetch } : {}) };
      } catch { return null; }
    },
  };
}

export const txtName = domain => '_agentsam-sso.' + domain;
export async function verifySsoDomain(domain, challenge, fetchImpl = fetch) {
  if (!normalizeSsoDomain(domain) || !/^agentsam-sso=[a-f0-9]{64}$/.test(challenge)) return false;
  const url = new URL('https://cloudflare-dns.com/dns-query');
  url.searchParams.set('name', txtName(domain)); url.searchParams.set('type', 'TXT');
  const res = await fetchImpl(url.toString(), { headers: { accept: 'application/dns-json' },
    redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error('domain_dns_unavailable');
  const doc = await res.json();
  return doc.Status === 0 && (doc.Answer || []).some(record => record.type === 16 &&
    record.name?.toLowerCase().replace(/\.$/, '') === txtName(domain) &&
    (record.data === challenge || record.data === JSON.stringify(challenge)));
}

/** No account id, provider credentials or permissions are accepted from a client as authority. */
export async function handleSsoSettings(request, env, { userId, accountId, stepUp, decryptSecret, saveSecret, fetchImpl = fetch }) {
  const db = env.DB;
  if (!userId || !accountId) return response({ ok: false, error: 'unauthorized' }, 401);
  try {
    const member = await db.prepare(`SELECT m.role FROM account_memberships m JOIN accounts a ON a.id = m.account_id
      WHERE m.account_id = ? AND m.user_id = ? AND m.status = 'active' AND a.status = 'active'`).bind(accountId, userId).first();
    if (!member || !['owner', 'admin'].includes(member.role)) return response({ ok: false, error: 'workspace_admin_required' }, 403);
    const origin = new URL(request.url).origin;
    if (request.method === 'GET') {
      const { results } = await db.prepare(`SELECT t.provider_id AS id, t.domain, t.issuer, t.challenge, t.verified_at, t.public_client,
        p.display_name AS label, p.client_id, p.is_enabled, p.redirect_uris,
        CASE WHEN t.public_client = 1 THEN 1 WHEN s.id IS NOT NULL AND s.service_name = 'identity_sso' AND s.is_active = 1 AND (s.expires_at IS NULL OR s.expires_at > unixepoch()) THEN 1 ELSE 0 END AS credential_ready
        FROM identity_sso_trust t JOIN oauth_providers p ON p.id = t.provider_id
        LEFT JOIN user_secrets s ON s.id = p.vault_client_secret_id AND s.account_id = t.account_id
        WHERE t.account_id = ? ORDER BY p.display_name`).bind(accountId).all();
      return response({ ok: true, providers: (results || []).map(row => ({ ...row, txt_name: txtName(row.domain),
        redirect_uri: parseScopes(row.redirect_uris)[0] || origin + '/api/oauth/sso/' + row.id + '/callback' })) });
    }
    if (request.method !== 'POST') return response({ ok: false, error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== origin) return response({ ok: false, error: 'same_origin_required' }, 403);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return response({ ok: false, error: 'invalid_request' }, 400);
    const action = body.action;
    if (!['create', 'verify', 'enable', 'disable'].includes(action)) return response({ ok: false, error: 'invalid_action' }, 400);
    // Bind confirmation to the exact mutation, including immutable draft details.
    const fields = action === 'create' ? [body.domain, body.issuer, body.clientId, body.label] : [body.id];
    if (fields.some(x => typeof x !== 'string' || x.length > 512)) return response({ ok: false, error: 'invalid_request' }, 400);
    if (action === 'create' && body.publicClient !== true && (typeof body.clientSecret !== 'string' || body.clientSecret.length < 8 || body.clientSecret.length > 4096)) return response({ ok: false, error: 'invalid_client_secret' }, 400);
    if (action === 'create') fields.push(body.publicClient === true ? 'public' : 'confidential', body.publicClient === true ? '' : body.clientSecret);
    const proofAction = 'sso:' + action + ':' + Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(JSON.stringify(fields)))), x => x.toString(16).padStart(2, '0')).join('');
    const refusal = await stepUp(proofAction, body.assertion);
    if (refusal) return response(refusal.body, refusal.status);
    if (action === 'create') {
      const domain = normalizeSsoDomain(body.domain), issuer = body.issuer.trim(), label = body.label.trim(), clientId = body.clientId.trim();
      if (!domain || !publicHttps(issuer) || new URL(issuer).search || !label || label.length > 80 || !clientId ||
          clientId.length > 255) return response({ ok: false, error: 'invalid_provider_configuration' }, 400);
      const count = await db.prepare('SELECT COUNT(*) AS total FROM identity_sso_trust WHERE account_id = ?').bind(accountId).first();
      if (Number(count?.total) >= 20) return response({ ok: false, error: 'provider_limit_reached' }, 409);
      const id = 'sso_' + crypto.randomUUID().replace(/-/g, '');
      const challenge = 'agentsam-sso=' + Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2, '0')).join('');
      // Dedicated SSO secrets are written through the existing Vault service, never selected from unrelated provider keys.
      const publicClient = body.publicClient === true;
      const secretId = publicClient ? null : await saveSecret(id, body.clientSecret);
      if (!publicClient && !secretId) return response({ ok: false, error: 'vault_credential_unavailable' }, 503);
      await db.batch([
        db.prepare(`INSERT INTO oauth_providers (id, name, display_name, client_id, client_secret_encrypted,
          auth_url, token_url, user_info_url, scopes, is_enabled, created_at, updated_at, vault_client_secret_id, redirect_uris)
          VALUES (?, ?, ?, ?, '', '', '', '', '[]', 0, unixepoch(), unixepoch(), ?, ?)`).bind(id, id, label, clientId, secretId, JSON.stringify([origin + '/api/oauth/sso/' + id + '/callback'])),
        db.prepare(`INSERT INTO identity_sso_trust (provider_id, account_id, domain, issuer, challenge, public_client)
          VALUES (?, ?, ?, ?, ?, ?)`).bind(id, accountId, domain, issuer, challenge, publicClient ? 1 : 0),
      ]);
      return response({ ok: true, id }, 201);
    }
    const row = await db.prepare(`SELECT t.*, p.is_enabled, p.vault_client_secret_id
      FROM identity_sso_trust t JOIN oauth_providers p ON p.id = t.provider_id
      WHERE t.provider_id = ? AND t.account_id = ?`).bind(body.id, accountId).first();
    if (!row) return response({ ok: false, error: 'provider_not_found' }, 404);
    if (action === 'disable') {
      await db.prepare('UPDATE oauth_providers SET is_enabled = 0, updated_at = unixepoch() WHERE id = ?').bind(row.provider_id).run();
      return response({ ok: true });
    }
    if (action === 'verify' || action === 'enable') {
      if (!await verifySsoDomain(row.domain, row.challenge, fetchImpl)) return response({ ok: false, error: 'dns_proof_not_found' }, 409);
      if (action === 'verify') {
        // Do not contact user-supplied provider endpoints until domain ownership is demonstrated.
        const d = await discoverSsoIssuer(row.issuer, fetchImpl, row.public_client === 1);
        await db.batch([
          db.prepare(`UPDATE identity_sso_trust SET verified_at = unixepoch(), jwks_uri = ?, token_auth_method = ?
            WHERE provider_id = ? AND account_id = ?`).bind(d.jwksUri, d.tokenAuthMethod, row.provider_id, accountId),
          db.prepare(`UPDATE oauth_providers SET auth_url = ?, token_url = ?, user_info_url = ?, is_enabled = 0, updated_at = unixepoch()
            WHERE id = ?`).bind(d.authUrl, d.tokenUrl, d.userInfoUrl, row.provider_id),
        ]);
        return response({ ok: true });
      }
      if (!row.verified_at || !row.jwks_uri) return response({ ok: false, error: 'provider_verification_required' }, 409);
      if (!row.public_client) {
        const secret = await db.prepare(`SELECT id, account_id, secret_name, service_name, secret_value_encrypted, metadata_json
          FROM user_secrets WHERE id = ? AND account_id = ? AND service_name = 'identity_sso' AND is_active = 1
          AND (expires_at IS NULL OR expires_at > unixepoch())`).bind(row.vault_client_secret_id, accountId).first();
        if (!secret || !await decryptSecret(env, secret, accountId)) return response({ ok: false, error: 'vault_credential_unavailable' }, 409);
      }
      await db.prepare('UPDATE oauth_providers SET is_enabled = 1, updated_at = unixepoch() WHERE id = ?').bind(row.provider_id).run();
      return response({ ok: true });
    }
  } catch {
    return response({ ok: false, error: 'sso_configuration_unavailable' }, 503);
  }
}
