import {
  resolveAccountCredential,
  storeAccountCredential,
} from '@inneranimalmedia/agentsam-vault';
import { resolveAccountCredentialById } from '../../../../packages/agentsam-vault/src/runtime/account-resolver.js';
import { resolveAccountOAuthCredential } from '../../../../packages/agentsam-vault/src/runtime/oauth-resolver.js';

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
      const refresh = options.oauthRefreshers?.[provider];
      return resolveAccountOAuthCredential({
        env,
        accountId: authenticatedAccountId,
        provider,
        accountIdentifier: query.accountIdentifier || null,
        connectionId: query.connectionId || null,
        scope: query.scope || null,
        oauthOwner: query.oauthOwner || options.oauthOwner || null,
        oauthClientId: query.oauthClientId || options.oauthClientIds?.[provider] || null,
        refresh: typeof refresh === 'function' ? refresh : null,
        actor: options.actor || query.actor || 'agentsam:provider-runtime',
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
