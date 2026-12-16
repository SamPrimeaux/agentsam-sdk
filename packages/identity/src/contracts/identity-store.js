/**
 * Canonical IdentityStore contract shared by every deployment.
 * Adapters (SQLite, portable D1, existing account-owned IAM D1) translate physical
 * schemas only. They do not define separate identity authorities or policy.
 * accounts.id is the account authority; user ids identify actors and memberships
 * determine which account an actor may operate on.
 * The identity service never imports Cloudflare/D1 APIs for product logic.
 *
 * Company / native handoff / provider-connection behavior belong on this contract
 * (not undocumented adapter-only magic). Password recovery remains a separate
 * storage-agnostic service (createPasswordResetService + injected {get,put,delete});
 * adapters supply user lookup / password update hooks, not a mandatory SQL reset table.
 */

/**
 * @typedef {object} IdentityUser
 * @property {string} id
 * @property {string} email
 * @property {string|null} [display_name]
 * @property {string|null} [password_hash]
 * @property {string|null} [salt]
 * @property {string} [status]
 * @property {number} created_at
 * @property {number} updated_at
 */

/**
 * @typedef {object} IdentitySession
 * @property {string} id
 * @property {string} user_id
 * @property {string|null} [email]
 * @property {string|null} [provider]
 * @property {string|null} [provider_subject]
 * @property {string|null} [display_name]
 * @property {'browser'|'desktop'} [type]
 * @property {string|null} [account_id]
 * @property {string|null} [auth_flow_id]
 * @property {string|null} [app_id]
 * @property {string|null} [client_id]
 * @property {string|null} [device_id_hash]
 * @property {string|null} [device_name]
 * @property {string|null} [platform]
 * @property {string|null} [os_version]
 * @property {string|null} [app_version]
 * @property {string|null} [sdk_version]
 * @property {string|null} [auth_method]
 * @property {number|null} [verified_at]
 * @property {number} expires_at
 * @property {number|null} [revoked_at]
 * @property {number} created_at
 * @property {number|null} [last_active_at]
 */

/**
 * @typedef {object} OAuthTransaction
 * @property {string} state
 * @property {string} provider
 * @property {string} code_verifier
 * @property {string|null} [return_to]
 * @property {string} app_id
 * @property {'desktop'|string|null} [client_type]
 * @property {string|null} [native_challenge]
 * @property {string|null} [native_redirect]
 * @property {string|null} [flow_id]
 * @property {string|null} [client_id]
 * @property {string|null} [device_id_hash]
 * @property {string|null} [device_name]
 * @property {string|null} [platform]
 * @property {string|null} [os_version]
 * @property {string|null} [app_version]
 * @property {string|null} [sdk_version]
 * @property {string|null} [auth_method]
 * @property {number} expires_at
 * @property {number} created_at
 * @property {number|null} [consumed_at]
 */

/**
 * @typedef {object} AuthEventInput
 * @property {string} [userId]
 * @property {string} [accountId]
 * @property {string} eventType
 * @property {string} [flowId]
 * @property {string} [sessionId]
 * @property {string} [stage]
 * @property {string} [reasonCode]
 * @property {string} [appId]
 * @property {string} [clientId]
 * @property {string} [clientType]
 * @property {string} [deviceIdHash]
 * @property {string} [deviceName]
 * @property {string} [platform]
 * @property {string} [osVersion]
 * @property {string} [appVersion]
 * @property {string} [sdkVersion]
 * @property {string} [authMethod]
 * @property {number} [durationMs]
 * @property {string} [requestId]
 * @property {string} [status]
 * @property {string} [provider]
 * @property {object} [session]
 * @property {object} [capabilities]
 * @property {object} [activity]
 * @property {object} [client]
 * @property {object} [metadata]
 * @property {Request} [request]
 */

/**
 * @typedef {object} CompanyProfile
 * @property {string} id
 * @property {string} slug
 * @property {string} name
 * @property {string|null} [legalName]
 * @property {string|null} [logoUrl]
 * @property {string|null} [faviconUrl]
 * @property {string|null} [primaryColor]
 * @property {string|null} [authBgColor]
 * @property {string|null} [supportEmail]
 * @property {string|null} [websiteUrl]
 * @property {string|null} [tagline]
 * @property {object} [meta]
 * @property {number} [createdAt]
 * @property {number} [updatedAt]
 */

/**
 * @typedef {object} ProviderConnection
 * @property {string} id
 * @property {string} user_id
 * @property {string} provider
 * @property {string[]} granted_scopes
 * @property {string} credential_ref
 * @property {number|null} [expires_at]
 * @property {boolean} [refreshable]
 * @property {number} created_at
 * @property {number} updated_at
 */

/**
 * @typedef {object} IdentityStore
 * @property {number} schemaVersion
 * @property {(email: string) => Promise<IdentityUser|null>} findUserByEmail
 * @property {(userId: string) => Promise<IdentityUser|null>} findUserById
 * @property {(input: { email: string, passwordHash?: string|null, salt?: string|null, displayName?: string|null }) => Promise<IdentityUser>} createUser
 * @property {(userId: string, passwordHash: string, salt: string) => Promise<void>} updateUserPassword
 * @property {(provider: string, providerSubject: string) => Promise<IdentityUser|null>} findUserByProvider
 * @property {(input: { accountId: string, provider: string, providerSubject: string, email?: string|null }) => Promise<string>} upsertProviderIdentity
 * @property {(input: { userId: string, email?: string|null, provider?: string, providerSubject?: string|null, displayName?: string|null, type?: 'browser'|'desktop' }) => Promise<IdentitySession>} createSession
 * @property {(sessionId: string) => Promise<IdentitySession|null>} getSession
 * @property {(sessionId: string, reason?: string) => Promise<{ ok: true, reason: string }>} revokeSession — reason is persisted (bounded, lowercase, underscores) where the store has a revoke_reason column
 * @property {(input: { state: string, provider: string, codeVerifier: string, returnTo?: string|null, appId: string, ttlSeconds?: number, clientType?: string, nativeChallenge?: string, nativeRedirect?: string }) => Promise<void>} createOAuthTransaction
 * @property {(state: string) => Promise<OAuthTransaction|null>} consumeOAuthTransaction
 * @property {(input: AuthEventInput) => Promise<void>} logAuthEvent
 * @property {(userId: string) => Promise<{ loginCount: number, activeSessionCount: number, lastLoginAt: number|null }>} [countAuthActivity]
 * @property {(input: { handoffHash: string, sessionId: string, challenge: string, ttlSeconds?: number }) => Promise<void>} createNativeHandoff
 * @property {(handoffHash: string) => Promise<{ session_id: string, challenge: string }|null>} consumeNativeHandoff
 * @property {(slug?: string) => Promise<CompanyProfile|null>} getCompanyBySlug
 * @property {(hostname: string|null|undefined) => Promise<CompanyProfile|null>} getCompanyByHost
 * @property {() => Promise<CompanyProfile|null>} getDefaultCompany
 * @property {(input: object) => Promise<CompanyProfile|null>} upsertCompany
 * @property {(input: { userId: string, provider: string, credentialRef: string, grantedScopes?: string[], expiresAt?: number|null, refreshable?: boolean }) => Promise<string>} upsertProviderConnection
 * @property {(userId: string, provider: string) => Promise<ProviderConnection|null>} getProviderConnection
 */

/** Portable pack schema_version after 005_identity_company_native. */
export const IDENTITY_STORE_SCHEMA_VERSION = 4;

export const IDENTITY_PACKS = Object.freeze({
  CORE: 'identity.core',
  OAUTH_CLIENT: 'identity.oauth-client',
  OAUTH_SERVER: 'identity.oauth-server',
  /** Optional future — not part of portable core. Recovery stays KV/injected today. */
  RECOVERY: 'identity.recovery',
});

/**
 * Structured routing / schema failures — never silently redirect to "/".
 */
export class IdentityRoutingError extends Error {
  /**
   * @param {string} code
   * @param {string} [message]
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = 'IdentityRoutingError';
    this.code = code;
    this.details = details;
  }
}

export class IdentitySchemaError extends Error {
  /**
   * @param {string} code
   * @param {string} [message]
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = 'IdentitySchemaError';
    this.code = code;
    this.details = details;
  }
}
