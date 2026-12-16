/**
 * @deprecated Hosted OAuth persistence now belongs to @inneranimalmedia/agentsam-identity.
 * Keep this module as a compatibility re-export for older imports and tests.
 */
export {
  createAccountOwnedD1OAuthStore,
  createAccountOwnedD1ConsentStateStore,
  createHostedOAuthStore,
  createHostedConsentStateStore,
} from '../../../../packages/identity/src/oauth/account-owned-d1-store.js';
