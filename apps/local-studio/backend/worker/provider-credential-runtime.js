import {
  resolveAccountCredential,
  storeAccountCredential,
} from '@inneranimalmedia/agentsam-vault';
import { resolveAccountCredentialById } from '@inneranimalmedia/agentsam-vault';
import {
  getPluginOAuthCredentials,
  markPluginOAuthGrantRefreshFailure,
  markPluginOAuthGrantRefreshSuccess,
  normalizePluginOAuthScopes,
  resolvePluginOAuthGrant,
  updatePluginOAuthGrantCredentials,
  withPluginOAuthRefreshLease,
} from "./plugin-oauth-store.js";

/**
 * Bind the portable Vault resolver to the authenticated Worker principal.
 * Provider adapters receive an opaque connection selector and never own SQL,
 * encryption, decryption, or audit behavior.
 */
export function createAccountProviderCredentialResolver(env, accountId, options = {}) {
  const authenticatedAccountId = String(accountId || '').trim();
  return Object.freeze({
    async resolve(query = {}) {
      if (!authenticatedAccountId) return null;
      if (query.accountId && String(query.accountId) !== authenticatedAccountId) {
        throw new Error('credential_account_scope_mismatch');
      }
      return resolveAccountCredential({
        env,
        accountId: authenticatedAccountId,
        provider: query.provider,
        kind: query.kind || 'provider_api_key',
        connectionId: query.connectionId || query.credentialId || null,
        secretName: query.secretName || null,
        purpose: query.purpose || null,
        scope: query.scope || null,
        allowLatest: query.allowLatest === true,
        actor: options.actor || query.actor || 'agentsam:provider-runtime',
      });
    },
    async resolveById(query = {}) {
      if (!authenticatedAccountId) return null;
      if (query.accountId && String(query.accountId) !== authenticatedAccountId) {
        throw new Error('credential_account_scope_mismatch');
      }
      return resolveAccountCredentialById({
        env,
        accountId: authenticatedAccountId,
        credentialId: query.credentialId,
        purpose: query.purpose || null,
        scope: query.scope || null,
        actor: options.actor || query.actor || 'agentsam:provider-runtime',
      });
    },
    async resolveOAuth(query = {}) {
      if (!authenticatedAccountId) return null;
      if (query.accountId && String(query.accountId) !== authenticatedAccountId) {
        throw new Error('credential_account_scope_mismatch');
      }
      const provider = String(query.provider || '').trim().toLowerCase();
      if (!provider) return null;
      const rawConnectionId = String(query.connectionId || query.accountIdentifier || '').trim();
      const selected = !rawConnectionId ? ''
        : rawConnectionId.startsWith('pinst_') || rawConnectionId.startsWith('pgrant_')
          || rawConnectionId.toLowerCase().startsWith(provider+':')
          ? rawConnectionId : provider+':'+rawConnectionId;
      let grant = await resolvePluginOAuthGrant(env,authenticatedAccountId,provider,selected,{
        pluginKey:query.pluginKey || query.plugin_key,
        clientId:query.oauthClientId,
      });
      if (!grant) return null;
      if (query.oauthClientId && String(grant.client_id || '') !== String(query.oauthClientId)) {
        throw new Error('plugin_oauth_client_mismatch');
      }
      let scopes = normalizePluginOAuthScopes(grant.scopes_json || []);
      if (query.scope && !scopes.includes(String(query.scope).trim())) {
        throw new Error('plugin_oauth_scope_not_granted');
      }
      let credentials = await getPluginOAuthCredentials(env,grant);
      const now = Math.floor(Date.now()/1000);
      const expiresAt = Number(credentials.expires_at || grant.expires_at || 0);
      if (expiresAt && expiresAt <= now + 90) {
        await withPluginOAuthRefreshLease(env,grant,async (current) => {
          grant = current;
          credentials = await getPluginOAuthCredentials(env,grant);
          scopes = normalizePluginOAuthScopes(grant.scopes_json || []);
          if (Number(credentials.expires_at || grant.expires_at || 0) > now + 90) return;
          const refresh = options.oauthRefreshers?.[provider];
          if (typeof refresh !== 'function' || !credentials.refresh_token) {
            await markPluginOAuthGrantRefreshFailure(env,grant,'OAUTH_RECONNECT_REQUIRED',{authError:true});
            throw new Error('plugin_oauth_reconnect_required');
          }
          let next;
          try {
            next = await refresh({
              provider,accountId:authenticatedAccountId,
              accountIdentifier:grant.provider_account_id,
              refreshToken:credentials.refresh_token,
              grantedScopes:scopes,
              metadata:credentials.metadata || {},signal:AbortSignal.timeout(15000),
            });
          } catch {
            await markPluginOAuthGrantRefreshFailure(env,grant,'OAUTH_REFRESH_UNAVAILABLE',{authError:false});
            throw new Error('plugin_oauth_refresh_unavailable');
          }
          const accessToken = String(next?.access_token || '').trim();
          const lifetime = Number(next?.expires_in || 0);
          if (!accessToken || !Number.isFinite(lifetime) || lifetime <= 0) {
            await markPluginOAuthGrantRefreshFailure(env,grant,'OAUTH_REFRESH_INVALID',{authError:false});
            throw new Error('plugin_oauth_refresh_invalid');
          }
          const nextScopes = normalizePluginOAuthScopes(next.scope || scopes).filter(scope=>scopes.includes(scope));
          if (query.scope && !nextScopes.includes(String(query.scope).trim())) {
            throw new Error('plugin_oauth_scope_not_granted');
          }
          const nextExpiry = now + Math.floor(lifetime);
          credentials = {
            ...credentials,
            access_token:accessToken,
            refresh_token:String(next.refresh_token || credentials.refresh_token),
            expires_at:nextExpiry,
            scopes:nextScopes,
          };
          const updated = await updatePluginOAuthGrantCredentials(env,grant,credentials,{
            scopes:nextScopes,expiresAt:nextExpiry,
          });
          await markPluginOAuthGrantRefreshSuccess(env,updated || grant);
          scopes = nextScopes;
        });
      }
      return Object.freeze({
        source:'oauth',
        value:String(credentials.access_token || ''),
        provider,
        accountId:authenticatedAccountId,
        accountIdentifier:String(grant.provider_account_id || ''),
        connectionId:grant.installation_id,
        scopes,
        expiresAt:credentials.expires_at == null ? null : Number(credentials.expires_at),
        actor:options.actor || query.actor || 'agentsam:provider-runtime',
      });
    },
  });
}

export async function resolveAccountProviderCredential(env, accountId, query = {}) {
  const resolver = createAccountProviderCredentialResolver(env, accountId, query);
  return resolver.resolve({ ...query, accountId });
}

/** Store a provider-managed app secret (for example a webhook signing secret). */
export async function storeAccountProviderSecret(env, accountId, input = {}) {
  return storeAccountCredential({
    env,
    accountId,
    provider: input.provider,
    secretName: input.secretName,
    value: input.value,
    kind: input.kind || 'app_secret',
    secretType: input.secretType || 'token',
    description: input.description || null,
    purpose: input.purpose || null,
    resourceScope: input.resourceScope || null,
    scopes: input.scopes || [],
    actor: input.actor || 'agentsam:provider-runtime',
  });
}
