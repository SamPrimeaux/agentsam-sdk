/**
 * Account-aware credential resolver shared by provider and identity runtimes.
 *
 * A provider adapter asks for a credential by provider/purpose. The host owns
 * account identity, connection selection, authorization, lookup and unwrap.
 * Plaintext is returned only to the trusted caller for the lifetime of that
 * execution; it is never persisted by this package.
 */

const DEFAULT_ENV_MAP = Object.freeze({
  openai: 'OPENAI_API_KEY',
  meta: 'MODEL_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  cursor: 'CURSOR_API_KEY',
  xai: 'XAI_API_KEY',
  cloudflare: 'CLOUDFLARE_API_TOKEN',
  agentsam: 'AGENTSAM_API_KEY',
});

/**
 * @typedef {object} CredentialResolverOptions
 * @property {(query: CredentialResolveQuery) => Promise<CredentialVaultMetadata|null>} [lookupVaultMeta]
 * @property {(ref: string, query?: CredentialResolveQuery, metadata?: CredentialVaultMetadata) => Promise<string|null>} [unwrap]
 * @property {Record<string, string|undefined>} [env]
 * @property {Record<string, string>} [envMap]
 * @property {boolean} [allowEnvironmentFallback]
 */

/**
 * @typedef {object} CredentialResolveQuery
 * @property {string} provider
 * @property {string} [accountId] Authenticated owner supplied by the host, never tool input.
 * @property {string} [connectionId] Explicit provider connection/credential record.
 * @property {string} [credentialId] Explicit credential record id.
 * @property {string} [secretName] Optional named credential selector.
 * @property {string} [kind] Credential kind, e.g. provider_api_key or app_secret.
 * @property {string} [purpose] Purpose within a provider, e.g. webhook_signing.
 * @property {string} [capability] Requested capability for host-side authorization/audit.
 * @property {string} [scope] Resource scope for host-side authorization/audit.
 * @property {boolean} [allowEnvironmentFallback] Opt-in compatibility fallback for this request.
 * @property {boolean} [allowLatest] Explicitly allow legacy latest-credential selection.
 * @property {string|null} [explicit] Legacy trusted-host override; never populate from model input.
 */

/**
 * @typedef {object} CredentialVaultMetadata
 * @property {string} ref Opaque credential reference, never plaintext.
 * @property {string} [last4]
 * @property {string} [credentialId]
 * @property {string} [connectionId]
 * @property {string} [label]
 * @property {string} [kind]
 * @property {string} [purpose]
 * @property {string} [provider]
 * @property {string} [accountId]
 */

/**
 * @param {CredentialResolverOptions} options
 */
export function createCredentialResolver(options = {}) {
  const envMap = { ...DEFAULT_ENV_MAP, ...(options.envMap || {}) };
  const env = options.env || {};

  return Object.freeze({
    /**
     * @param {CredentialResolveQuery} query
     * @returns {Promise<({ source: 'explicit'|'vault'|'environment', value: string, last4?: string, credentialId?: string, connectionId?: string, label?: string, provider: string, accountId?: string, kind?: string, purpose?: string })|null>}
     */
    async resolve(query = {}) {
      const provider = String(query.provider || '').trim().toLowerCase();
      if (!provider) return null;
      const normalized = { ...query, provider };

      // Explicit values remain for trusted legacy host callers only. Provider
      // tools must never forward model-authored arguments into this property.
      const explicit = String(query.explicit || '').trim();
      if (explicit) {
        return { source: 'explicit', value: explicit, last4: explicit.slice(-4), provider,
          accountId: query.accountId, kind: query.kind, purpose: query.purpose };
      }

      if (typeof options.lookupVaultMeta === 'function' && typeof options.unwrap === 'function') {
        const meta = await options.lookupVaultMeta(normalized);
        if (meta?.ref) {
          const value = await options.unwrap(meta.ref, normalized, meta);
          if (value) {
            return {
              source: 'vault',
              value,
              last4: meta.last4 || value.slice(-4),
              credentialId: meta.credentialId || meta.ref,
              connectionId: meta.connectionId || meta.credentialId || meta.ref,
              label: meta.label,
              provider,
              accountId: meta.accountId || query.accountId,
              kind: meta.kind || query.kind,
              purpose: meta.purpose || query.purpose,
            };
          }
        }
      }

      const allowEnvironmentFallback = query.allowEnvironmentFallback
        ?? options.allowEnvironmentFallback
        ?? true;
      if (allowEnvironmentFallback) {
        const envName = envMap[provider];
        const fromEnv = envName ? String(env[envName] || '').trim() : '';
        if (fromEnv) {
          return { source: 'environment', value: fromEnv, last4: fromEnv.slice(-4), provider,
            accountId: query.accountId, kind: query.kind, purpose: query.purpose };
        }
      }

      return null;
    },
  });
}
