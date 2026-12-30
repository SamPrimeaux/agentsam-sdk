/**
 * SSO providers are rows in oauth_providers. A row is offered for sign-in when
 * it is enabled, has a client id and userinfo URL, and either points at a vault
 * secret or registers its SSO callback as a public (PKCE only) client.
 */
const USABLE = `is_enabled = 1 AND user_info_url <> '' AND client_id <> ''
  AND (COALESCE(vault_client_secret_id, '') <> ''
    OR instr(COALESCE(redirect_uris, ''), '/api/oauth/sso/' || id || '/callback') > 0)`;

function scopeList(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.filter((scope) => typeof scope === 'string') : [];
  } catch { return []; }
}

export function createSsoProviders(env, decryptSecret, { origin, selfFetch } = {}) {
  return {
    async list() {
      const { results } = await env.DB.prepare(
        `SELECT id, display_name FROM oauth_providers WHERE ${USABLE} ORDER BY display_name`,
      ).all();
      return (results || []).map((row) => ({ id: row.id, label: row.display_name }));
    },
    async load(id) {
      const row = await env.DB.prepare(
        `SELECT client_id, vault_client_secret_id, auth_url, token_url, user_info_url, scopes
         FROM oauth_providers WHERE id = ? AND ${USABLE}`,
      ).bind(id).first();
      if (!row) return null;
      let clientSecret = null;
      if (row.vault_client_secret_id) {
        const secret = await env.DB.prepare(
          `SELECT id, account_id, secret_name, service_name, secret_value_encrypted, metadata_json
           FROM user_secrets WHERE id = ? AND is_active = 1`,
        ).bind(row.vault_client_secret_id).first();
        // A row that names a secret never falls back to a public client.
        if (!secret) return null;
        clientSecret = await decryptSecret(env, secret, secret.account_id);
      }
      return {
        clientId: row.client_id,
        clientSecret,
        authUrl: row.auth_url, tokenUrl: row.token_url, userInfoUrl: row.user_info_url,
        scopes: scopeList(row.scopes),
        // A Worker cannot fetch its own hostname, so its own issuer is dispatched in-process.
        ...(selfFetch && new URL(row.token_url).origin === origin ? { fetch: selfFetch } : {}),
      };
    },
  };
}
