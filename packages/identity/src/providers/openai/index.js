import { createIdentityProvider } from '../../provider-contract.js';
import { openAIAuthorizationUrl, exchangeOpenAIIdentity } from './oauth.js';
export const OpenAIProvider = createIdentityProvider({
  id: 'openai',
  authorizeUrl: input => openAIAuthorizationUrl(input, input),
  exchangeCode: input => exchangeOpenAIIdentity(input, input),
  normalizeIdentity: profile => ({ provider: 'openai', subject: profile.subject, email: profile.email, emailVerified: Boolean(profile.email), name: profile.name }),
});
export * from './oauth.js';
