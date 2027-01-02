/**
 * @inneranimalmedia/agentsam-sdk/identity — Package #1
 *
 * Contracts, clients, adapters, scaffolding. Sensitive work stays in Identity Service.
 */
import { IdentityContractVersion, normalizeIdentityUser } from './contracts/identity.js';
import { normalizeIdentitySession } from './contracts/session.js';
import { IdentityProviders } from './contracts/provider.js';
import { normalizeExternalIdentity } from './contracts/external-identity.js';
import {
  createIdentityProvider,
  normalizeExternalIdentity as normalizeProviderIdentity,
} from './provider-contract.js';
import {
  identityProviders,
  getIdentityProvider,
  listIdentityProviders,
  GoogleProvider,
  GithubProvider,
  IamProvider,
  GcpProvider,
  EmailProvider,
  CloudflareProvider,
  ChatGptProvider,
  OpenAIProvider,
} from './providers/index.js';
import {
  STOCK_SIGN_IN_OPTIONS,
  CMS_STOCK_SIGN_IN_IDS,
  listStockSignInOptions,
  getStockSignInOption,
} from './contracts/sign-in-options.js';
import {
  createChatGptCmsAuthHost,
  normalizeChatGptIdentity,
  readChatGptUserFromHeaders,
  chatGPTSignInPath,
  chatGPTSignOutPath,
} from './providers/chatgpt/index.js';

export {
  IdentityContractVersion,
  normalizeIdentityUser,
  normalizeIdentitySession,
  IdentityProviders,
  normalizeExternalIdentity,
  createIdentityProvider,
  normalizeProviderIdentity,
  identityProviders,
  getIdentityProvider,
  listIdentityProviders,
  GoogleProvider,
  GithubProvider,
  IamProvider,
  GcpProvider,
  EmailProvider,
  CloudflareProvider,
  ChatGptProvider,
  OpenAIProvider,
  STOCK_SIGN_IN_OPTIONS,
  CMS_STOCK_SIGN_IN_IDS,
  listStockSignInOptions,
  getStockSignInOption,
  createChatGptCmsAuthHost,
  normalizeChatGptIdentity,
  readChatGptUserFromHeaders,
  chatGPTSignInPath,
  chatGPTSignOutPath,
};

export * from './core/index.js';
export * from './core/constants.js';
export {
  IDENTITY_ROUTE_IDS,
  REQUIRED_AUTH_ROUTE_IDS,
  defineRouteProjection,
  createRouteRegistry,
  projectionFromAppManifest,
} from './contracts/routes.js';
export {
  IDENTITY_STORE_SCHEMA_VERSION,
  IDENTITY_PACKS,
  IdentityRoutingError,
  IdentitySchemaError,
} from './contracts/identity-store.js';
export {
  resolvePostAuthDestination,
  beginLoginRedirect,
  resolveMountForPath,
  mountRequiresAuth,
  pathMatchesMount,
} from './server/post-auth.js';
export { verifyAppAuthContract, verifyAppPackage } from './app/verify-app.js';
export { DEFAULT_COMPANY_ID, DEFAULT_COMPANY_SLUG, normalizeCompanyRow } from './contracts/company.js';
export {
  buildOAuthConsentView,
  normalizeOAuthConsentCompany,
  normalizeOAuthConsentResource,
  normalizeOAuthConsentClient,
  normalizeOAuthConsentScope,
} from './oauth/consent-view.js';
export * from './contracts/auth-config.js';
export {
  OAUTH_STORE_METHODS,
  assertOAuthStoreContract,
  createPortableOAuthStore,
} from './oauth/oauth-store.js';
export {
  createAccountOwnedD1OAuthStore,
  createAccountOwnedD1ConsentStateStore,
  createHostedOAuthStore,
  createHostedConsentStateStore,
} from './oauth/account-owned-d1-store.js';
export { createPasswordResetService } from './recovery/password-reset.js';
export {
  finalizeInboundOAuth,
  registerFinalizeInboundOAuth,
} from './oauth/callback.js';
export {
  resolveOAuthCredentialLane,
  resolveIamPlatformCredentials,
  requireIamPlatformCredentials,
} from './oauth/credentials.js';
export {
  handleGoogleDesktopExchangeRequest,
  resolveGoogleExchangeSecret,
} from './oauth/goaude.js';
export { createCloudflareD1Adapter, createIamCompatIdentityAdapter } from './adapters/cloudflare-d1/index.js';
export {
  createSqliteIdentityAdapter,
  applySqliteIdentityMigrations,
  applyPortableIdentityMigrations,
  resolveIdentitySchemaPack,
} from './adapters/sqlite/index.js';
export { createPortableD1IdentityAdapter } from './adapters/portable-d1/index.js';
export { createIdentityService } from './server/identity-service.js';
export { handleIdentityWorkerRequest } from './server/worker-router.js';

/**
 * @typedef {Object} IdentityClientConfig
 * @property {import('./provider-contract.js').IdentityProvider[]} [providers]
 * @property {{ adapter?: string, binding?: string, baseUrl?: string }} [storage]
 * @property {{ cookie?: string }} [session]
 * @property {{ brand?: { name?: string, logoUrl?: string } }} [portal]
 */

/**
 * Internal runtime factory.
 * @param {IdentityClientConfig} config
 */
export function createIdentity(config = {}) {
  const providers = Array.isArray(config.providers) ? config.providers : listIdentityProviders();
  const storage = config.storage ?? { adapter: 'service' };
  const session = { cookie: config.session?.cookie ?? 'agentsam_session', ...config.session };
  const portal = config.portal ?? {};

  return Object.freeze({
    version: IdentityContractVersion,
    providers,
    storage,
    session,
    portal,
    getProvider(id) {
      const key = String(id || '').toLowerCase();
      return providers.find((p) => p.id === key) ?? getIdentityProvider(key);
    },
  });
}

/**
 * Customer-facing identity client.
 * SDK ships ergonomics; OAuth secrets + D1 writes stay server-side.
 *
 * @param {IdentityClientConfig} config
 */
export function createIdentityClient(config = {}) {
  const runtime = createIdentity(config);

  const providersApi = Object.freeze({
    google: () => runtime.getProvider('google'),
    github: () => runtime.getProvider('github'),
    gcp: () => runtime.getProvider('gcp'),
    email: () => runtime.getProvider('email'),
    get(id) {
      return runtime.getProvider(id);
    },
  });

  return Object.freeze({
    version: runtime.version,
    providers: providersApi,
    portal: runtime.portal,
    /** @param {Request} _request */
    async login(_request) {
      throw new Error('identity_login_requires_identity_service');
    },
    /** @param {Request} _request */
    async signup(_request) {
      throw new Error('identity_signup_requires_identity_service');
    },
    session: Object.freeze({
      /** @param {Request} _request */
      async fromRequest(_request) {
        throw new Error('identity_session_requires_identity_service');
      },
    }),
    user: Object.freeze({
      current: null,
    }),
    _runtime: runtime,
  });
}

export * from './providers/openai/oauth.js';
export { resolveOpenAIAccount } from './providers/openai/account.js';
