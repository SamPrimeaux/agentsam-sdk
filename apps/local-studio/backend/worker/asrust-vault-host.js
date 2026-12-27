import { createAsrustVaultCustody } from '@inneranimalmedia/agentsam-vault';
import codec from '@inneranimalmedia/agentsam-vault/asrust-host-codec';

const err = code => Object.assign(new Error(code), {code});
const text = (v, max=512) => typeof v === 'string' && v.length > 0 && v.length <= max;
export function parseVaultCustodyProfile(raw) {
  if (raw == null || raw === '') return null;
  let p;
  try { p = JSON.parse(raw); } catch { throw err('vault_kms_profile_invalid'); }
  if (!p || p.version !== 1 || !text(p.accountId) || !text(p.keyId) ||
      !/^(aak_|brk_)[A-Za-z0-9_-]+$/.test(p.credential || '') ||
      typeof p.writeEnabled !== 'boolean' || !text(p.writeTarget?.service) ||
      !text(p.writeTarget?.name) || !p.writeTarget.name.startsWith('agentsam-kms-canary-'))
    throw err('vault_kms_profile_invalid');
  return Object.freeze({accountId:p.accountId,keyId:p.keyId,credential:p.credential,
    writeEnabled:p.writeEnabled,writeTarget:Object.freeze({service:p.writeTarget.service,name:p.writeTarget.name})});
}
export function withAsrustVaultCustody(env, injectedCodec = codec) {
  if (env.ASRUST_VAULT_CUSTODY || !env.ASRUST_VAULT_PROFILE) return env;
  // The profile is a deployment secret, not a request parameter. An invalid
  // configuration refuses writes rather than silently selecting legacy custody.
  let profile;
  try { profile = parseVaultCustodyProfile(env.ASRUST_VAULT_PROFILE); }
  catch {
    return {...env, ASRUST_VAULT_CUSTODY: {
      shouldWrite: async () => { throw err('vault_kms_profile_invalid'); },
      open: async () => { throw err('vault_kms_profile_invalid'); },
    }};
  }
  const matches = (accountId, row) => profile.accountId === accountId &&
    profile.writeEnabled && row?.service === profile.writeTarget.service && row?.name === profile.writeTarget.name;
  if (!injectedCodec || !env.ASRUST?.fetch) {
    return {...env, ASRUST_VAULT_CUSTODY: {
      shouldWrite: async (accountId,row) => { if (matches(accountId,row)) throw err('vault_kms_unavailable'); return false; },
      open: async () => { throw err('vault_kms_unavailable'); },
    }};
  }
  const custody = createAsrustVaultCustody({
    binding: env.ASRUST, ...injectedCodec,
    profileForAccount: async accountId => accountId === profile.accountId ? profile : null,
  });
  return {...env, ASRUST_VAULT_CUSTODY: custody};
}
export async function provisionCanaryCustody(env, accountId) {
  const profile = parseVaultCustodyProfile(env.ASRUST_VAULT_PROFILE);
  if (!profile || !profile.writeEnabled || profile.accountId !== accountId) throw err('vault_kms_profile_unavailable');
  if (!env.ASRUST_VAULT_CUSTODY?.provision) throw err('vault_kms_unavailable');
  return env.ASRUST_VAULT_CUSTODY.provision(accountId);
}
