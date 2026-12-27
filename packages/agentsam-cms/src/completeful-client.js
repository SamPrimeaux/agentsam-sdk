// Host adapter for the canonical Completeful provider.
//
// The CMS owns account/Vault resolution and deployment policy. The provider
// package owns URL construction, typed requests, response metadata and write
// guardrails. This file deliberately contains no second HTTP client.
import {
  CompletefulApiError,
  completefulApiBase as providerApiBase,
  completefulKeyMode as providerKeyMode,
  createCompletefulClient,
} from '@inneranimalmedia/agentsam-provider-completeful';

export { CompletefulApiError };

export async function completefulApiBaseForEnvironment(env) {
  try {
    const { resolveCompletefulApiOrigin } = await import('./integration-config.js');
    const resolved = await resolveCompletefulApiOrigin(env);
    return providerApiBase(resolved?.origin);
  } catch {
    return providerApiBase();
  }
}

export async function completefulApiBase(env) {
  return completefulApiBaseForEnvironment(env);
}

export function completefulKeyMode(env) {
  return providerKeyMode(env?.CAPP_KEY);
}

export function completefulLiveWritesAllowed(env) {
  if (typeof env?.COMPLETEFUL_ALLOW_LIVE_WRITES === 'boolean') return env.COMPLETEFUL_ALLOW_LIVE_WRITES;
  return String(env?.COMPLETEFUL_ALLOW_LIVE_WRITES || '').toLowerCase() === 'true';
}

export async function completefulRequest(env, method, path, options = {}) {
  const apiUrl = await completefulApiBaseForEnvironment(env);
  const client = createCompletefulClient({
    apiKey: env?.CAPP_KEY,
    apiUrl,
    allowLiveWrites: completefulLiveWritesAllowed(env),
  });
  return client.request(method, path, options);
}

export function assertCompletefulMutationAllowed(env) {
  const client = createCompletefulClient({
    apiKey: env?.CAPP_KEY,
    allowLiveWrites: completefulLiveWritesAllowed(env),
    fetchImpl: async () => new Response(null, { status: 204 }),
  });
  return client.assertMutationAllowed();
}
