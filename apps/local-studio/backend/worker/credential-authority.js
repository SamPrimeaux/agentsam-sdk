/**
 * The one place this Worker resolves `aak_*` and `brk_*` keys.
 *
 * A deployment that binds an auth service (env.ASRUST) asks it, and only it: a
 * failed or unavailable service never falls back to the local check. Without
 * the binding, the SDK identity lookups run against env.DB.
 */
import { lookupAccountApiKey as localAccountLookup } from '@inneranimalmedia/agentsam-identity/core/account-api-key';
import { lookupServiceApiKey as localServiceLookup } from '@inneranimalmedia/agentsam-identity/core/service-api-key';

const CHECK_URL = 'https://auth.internal/v1/auth/check';

async function askAuthService(env, key) {
  const response = await env.ASRUST.fetch(CHECK_URL, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(5000),
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`auth_service_unavailable:${response.status}`);
  const principal = (await response.json())?.principal;
  if (!principal?.credential_id || !principal.account_id || !Array.isArray(principal.scopes)) {
    throw new Error('auth_service_invalid_response');
  }
  return principal;
}

export async function lookupAccountApiKey(env, bearer) {
  const key = String(bearer || '').trim();
  if (!key.startsWith('aak_')) return null;
  if (!env?.ASRUST) return localAccountLookup(env?.DB, key);
  const principal = await askAuthService(env, key);
  return principal && {
    id: principal.credential_id,
    accountId: principal.account_id,
    clientType: principal.client_type,
    scopes: principal.scopes,
  };
}

export async function lookupServiceApiKey(env, bearer) {
  const key = String(bearer || '').trim();
  if (!key.startsWith('brk_')) return null;
  if (!env?.ASRUST) return localServiceLookup(env?.DB, key);
  const principal = await askAuthService(env, key);
  return principal && {
    id: principal.credential_id,
    accountId: principal.account_id,
    clientType: principal.client_type,
    subjectType: principal.subject_type,
    subjectId: principal.subject_id,
    scopes: principal.scopes,
  };
}
