/**
 * SSO providers are rows in oauth_providers. A row is offered for sign-in only
 * when it is enabled, has a userinfo URL and points at a vault secret.
 */
const USABLE = `is_enabled = 1 AND COALESCE(vault_client_secret_id, '') <> '' AND user_info_url <> '' AND client_id <> ''`;

function scopeList(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.filter((scope) => typeof scope === 'string') : [];
  } catch { return []; }
}

export function createSsoProviders(env, decryptSecret) {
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
      const secret = await env.DB.prepare(
        `SELECT id, account_id, secret_name, service_name, secret_value_encrypted, metadata_json
         FROM user_secrets WHERE id = ? AND is_active = 1`,
      ).bind(row.vault_client_secret_id).first();
      if (!secret) return null;
      return {
        clientId: row.client_id,
        clientSecret: await decryptSecret(env, secret, secret.account_id),
        authUrl: row.auth_url, tokenUrl: row.token_url, userInfoUrl: row.user_info_url,
        scopes: scopeList(row.scopes),
      };
    },
  };
}
