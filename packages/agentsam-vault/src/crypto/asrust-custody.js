// Host-injected ASRust custody: the private generated protobuf package is
// supplied by the trusted host, never vendored into this public package.
// The binding is private; no external URL or caller-controlled token.
export const VAULT_FORMAT_ASRUST = 'asrust-v1';
const PREFIX = 'asrust:v1:';
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const fail = code => Object.assign(new Error(code), { code });

function encode(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decode(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 262144) throw fail('vault_kms_payload_invalid');
  try {
    const base = value.replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(base + '='.repeat((4 - base.length % 4) % 4)), c => c.charCodeAt(0));
  } catch { throw fail('vault_kms_payload_invalid'); }
}
export function isAsrustVaultEnvelope(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}
function context({accountId, service, name}) {
  for (const value of [accountId, service, name]) {
    if (typeof value !== 'string' || !value || value.length > 512) throw fail('vault_kms_context_invalid');
  }
  // Unambiguous purpose + account + row identity; legacy colon AAD remains
  // unchanged only for legacy ciphertext.
  return enc.encode(JSON.stringify(['agentsam:user_secrets', 1, accountId, service, name]));
}

/** A narrow account-key adapter over the existing ASRust private protobuf service.
 * Host owns selection, generated codec and credential resolution. No auto-mint,
 * default account credential, key creation on read, retries, or fallback.
 */
export function createAsrustVaultCustody({ binding, protobuf, schemas, profileForAccount }) {
  if (!binding?.fetch || !protobuf?.create || !protobuf?.toBinary || !protobuf?.fromBinary ||
      !schemas?.KeyRefSchema || !schemas?.CiphertextSchema || typeof profileForAccount !== 'function') throw fail('vault_kms_adapter_invalid');
  const {create, toBinary, fromBinary} = protobuf;
  const profile = async accountId => {
    if (typeof accountId !== 'string' || !accountId) throw fail('vault_kms_context_invalid');
    return profileForAccount(accountId);
  };
  const checked = async (accountId, scope) => {
    const p = await profile(accountId);
    if (!p || typeof p.keyId !== 'string' || !p.keyId || p.accountId !== accountId ||
        typeof p.credential !== 'string' || !/^(aak_|brk_)[A-Za-z0-9_-]+$/.test(p.credential)) throw fail('vault_kms_credential_unavailable');
    let response;
    try {
      response = await binding.fetch('https://auth.internal/v1/auth/check', {
        headers: {authorization: 'Bearer ' + p.credential},
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw fail('vault_kms_authority_denied');
      const principal = (await response.json())?.principal;
      if (!principal?.credential_id || principal.account_id !== accountId ||
          principal.subject_type !== 'account' || principal.subject_id !== accountId ||
          !Array.isArray(principal.scopes) || !principal.scopes.includes(scope)) throw fail('vault_kms_authority_denied');
    } catch (error) {
      throw fail(error?.code === 'vault_kms_authority_denied' ? error.code : 'vault_kms_unavailable');
    }
    return p;
  };
  const rpc = async (method, p, request) => {
    try {
      const req = schemas[method + 'RequestSchema'], res = schemas[method + 'ResponseSchema'];
      if (!req || !res) throw fail('vault_kms_adapter_invalid');
      const response = await binding.fetch('https://auth.internal/agentsam.asrust.kms.v1.KmsService/' + method, {
        method: 'POST', headers: { authorization: 'Bearer ' + p.credential, 'content-type': 'application/protobuf' },
        body: toBinary(req, create(req, request)), signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw fail(response.status === 401 || response.status === 403 ? 'vault_kms_authority_denied' : 'vault_kms_operation_failed');
      if (response.headers.get('cache-control') !== 'no-store') throw fail('vault_kms_response_invalid');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > 262144) throw fail('vault_kms_response_invalid');
      const result = fromBinary(res, bytes);
      if (!result?.receipt?.receiptId || result.error) throw fail('vault_kms_response_invalid');
      return result;
    } catch (error) {
      // Never expose provider bodies, request bytes, credential, or plaintext.
      const allowed = ['vault_kms_adapter_invalid','vault_kms_authority_denied','vault_kms_operation_failed','vault_kms_response_invalid'];
      throw fail(allowed.includes(error?.code) ? error.code : 'vault_kms_unavailable');
    }
  };
  const key = (accountId, p) => ({accountId, keyId:p.keyId});
  function validateCiphertext(cipher, accountId, p) {
    if (!cipher?.key || cipher.key.accountId !== accountId || cipher.key.keyId !== p.keyId ||
        !cipher.key.keyVersion || cipher.purpose !== 1 || !cipher.format || !cipher.ciphertext?.length)
      throw fail('vault_kms_response_invalid');
  }
  const allowedWrite = (p, row) => p?.writeEnabled === true &&
    (!p.writeTarget || (p.writeTarget.service === row?.service && p.writeTarget.name === row?.name));
  return Object.freeze({
    async shouldWrite(accountId, row) { return allowedWrite(await profile(accountId), row); },
    // Explicit provisioning only. Normal write/read never creates or rotates keys.
    async provision(accountId) {
      const p = await checked(accountId, 'kms.keys.create');
      const result = await rpc('CreateKey', p, { keyId:p.keyId, algorithm:1, custodyMode:1 });
      if (result.key?.keyId !== p.keyId || result.key?.accountId !== accountId) throw fail('vault_kms_response_invalid');
      return {keyId:p.keyId, receiptId:result.receipt.receiptId};
    },
    async seal(row, plaintext) {
      const aad = context(row);
      const p = await checked(row.accountId, 'kms.encrypt');
      if (!allowedWrite(p, row)) throw fail('vault_kms_write_not_enabled');
      const bytes = enc.encode(plaintext);
      if (!bytes.length || bytes.length > 65536) throw fail('vault_kms_payload_invalid');
      try {
        const result = await rpc('Encrypt', p, {key:key(row.accountId,p), aad, plaintext:bytes});
        validateCiphertext(result.ciphertext, row.accountId, p);
        return PREFIX + encode(toBinary(schemas.CiphertextSchema, result.ciphertext));
      } finally { bytes.fill(0); }
    },
    async open(row, envelope) {
      const aad = context(row);
      if (!isAsrustVaultEnvelope(envelope)) throw fail('vault_kms_payload_invalid');
      const p = await checked(row.accountId, 'kms.decrypt');
      let ciphertext;
      try { ciphertext = fromBinary(schemas.CiphertextSchema, decode(envelope.slice(PREFIX.length))); }
      catch { throw fail('vault_kms_payload_invalid'); }
      validateCiphertext(ciphertext, row.accountId, p);
      const result = await rpc('Decrypt', p, {key:key(row.accountId,p), ciphertext, aad});
      if (!(result.plaintext instanceof Uint8Array) || !result.plaintext.length) throw fail('vault_kms_response_invalid');
      try { return dec.decode(result.plaintext); }
      catch { throw fail('vault_kms_response_invalid'); }
      finally { result.plaintext.fill(0); }
    },
  });
}
