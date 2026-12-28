import { decryptVaultSecret, encryptVaultSecret, importVaultMasterKey } from './crypto/aes-gcm.js';

export const KEY_CUSTODY_MODES = Object.freeze(['provider_managed', 'byok', 'hyok', 'xks', 'hsm']);
export const KEY_STATES = Object.freeze(['pending', 'active', 'revoked', 'retired']);
export const KEY_ACTIONS = Object.freeze(['encrypt', 'decrypt', 'rotate', 'revoke', 'retire', 'read_metadata']);

const enc = new TextEncoder();
const dec = new TextDecoder();

function bytesToB64(bytes) {
  let value = '';
  for (const byte of bytes) value += String.fromCharCode(byte);
  return btoa(value);
}

function b64ToBytes(value) {
  const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function clean(value) {
  return String(value ?? '').trim();
}

function id(prefix) {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
}

function fail(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function normalizePolicy(policy, accountId) {
  const principals = Array.isArray(policy?.principals) && policy.principals.length
    ? [...new Set(policy.principals.map(clean).filter(Boolean))]
    : [`account:${accountId}`];
  const actions = Array.isArray(policy?.actions) && policy.actions.length
    ? [...new Set(policy.actions.map(clean).filter((value) => KEY_ACTIONS.includes(value)))]
    : ['encrypt', 'decrypt', 'rotate', 'revoke', 'retire', 'read_metadata'];
  if (!actions.length) throw fail('vault_key_policy_actions_required');
  return Object.freeze({
    principals: Object.freeze(principals),
    actions: Object.freeze(actions),
    resources: Object.freeze(Array.isArray(policy?.resources) && policy.resources.length
      ? [...new Set(policy.resources.map(clean).filter(Boolean))]
      : ['*']),
    require_mfa: policy?.require_mfa === true,
  });
}

function normalizeMode(value) {
  const mode = clean(value || 'provider_managed').toLowerCase();
  if (!KEY_CUSTODY_MODES.includes(mode)) throw fail('vault_key_custody_mode_invalid');
  return mode;
}

function normalizeBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (typeof value === 'string' && value) return enc.encode(value);
  return null;
}

function publicKey(key, activeVersion = null) {
  return Object.freeze({
    id: key.id,
    account_id: key.account_id,
    name: key.name,
    custody_mode: key.custody_mode,
    provider: key.provider || null,
    state: key.state,
    active_version: Number(key.active_version || activeVersion?.version || 0) || null,
    policy: key.policy,
    created_at: key.created_at,
    updated_at: key.updated_at,
    revoked_at: key.revoked_at || null,
    retired_at: key.retired_at || null,
  });
}

function assertState(key, allowed) {
  if (!allowed.includes(key.state)) throw fail('vault_key_state_invalid', `Key is ${key.state}`);
}

/**
 * Portable key authority for AgentSam Vault.
 *
 * The manager owns key identity, policy, lifecycle and audit semantics. The
 * store owns persistence. Provider-managed/BYOK material is envelope-wrapped
 * under VAULT_MASTER_KEY; HYOK/XKS/HSM adapters never hand raw key material to
 * the manager and perform cryptography behind their external custody boundary.
 */
export function createVaultKeyManager({ store, rootKey, custodyAdapters = {}, now = () => Date.now(), idFactory = id } = {}) {
  if (!store || typeof store.insertKey !== 'function' || typeof store.insertVersion !== 'function') {
    throw new TypeError('Vault key manager requires a key store');
  }

  let rootCryptoKeyPromise;
  const root = async () => {
    if (!rootKey) throw fail('vault_root_key_required');
    rootCryptoKeyPromise ||= importVaultMasterKey(rootKey);
    return rootCryptoKeyPromise;
  };
  const stamp = () => new Date(now()).toISOString();
  const audit = async (event) => {
    if (typeof store.appendAudit === 'function') await store.appendAudit({ id: idFactory('vkaudit'), created_at: stamp(), ...event });
  };
  const wrap = async (keyId, version, material) => {
    const encoded = bytesToB64(material);
    const aad = `vault-key:${keyId}:v${version}`;
    return `w1:${await encryptVaultSecret(await root(), encoded, aad)}`;
  };
  const unwrap = async (keyId, version, wrapped) => {
    if (!String(wrapped || '').startsWith('w1:')) throw fail('vault_key_material_format_invalid');
    const aad = `vault-key:${keyId}:v${version}`;
    return b64ToBytes(await decryptVaultSecret(await root(), String(wrapped).slice(3), aad));
  };
  const adapterFor = (key) => custodyAdapters[key.custody_mode] || null;
  const authorize = (key, principal, action, resource = '*') => {
    const actor = clean(principal);
    const policy = key.policy || {};
    const principalAllowed = policy.principals?.includes('*') || policy.principals?.includes(actor);
    const actionAllowed = policy.actions?.includes('*') || policy.actions?.includes(action);
    const resourceAllowed = policy.resources?.includes('*') || policy.resources?.includes(resource);
    if (!principalAllowed || !actionAllowed || !resourceAllowed) throw fail('vault_key_policy_denied');
  };

  async function createKey({ accountId, name, custodyMode = 'provider_managed', provider = 'agentsam', material = null, externalRef = null, policy = {}, actor = `account:${accountId}` } = {}) {
    const account = clean(accountId);
    const label = clean(name);
    if (!account || !label) throw fail('vault_key_identity_required');
    const mode = normalizeMode(custodyMode);
    const key = {
      id: idFactory('vk'), account_id: account, name: label, custody_mode: mode,
      provider: clean(provider) || null, state: 'pending', active_version: 1,
      policy: normalizePolicy(policy, account), created_at: stamp(), updated_at: stamp(),
    };
    const adapter = custodyAdapters[mode];
    let version = { id: idFactory('vkv'), key_id: key.id, account_id: account, version: 1, status: 'active', created_at: stamp() };
    if (mode === 'hyok' || mode === 'xks' || mode === 'hsm') {
      if (!adapter?.createKey) throw fail('vault_external_custody_adapter_required');
      const external = await adapter.createKey({ accountId: account, keyId: key.id, name: label, provider: key.provider, policy: key.policy });
      version.external_ref = clean(external?.externalRef || external?.external_ref || externalRef);
      if (!version.external_ref) throw fail('vault_external_key_reference_required');
    } else {
      const bytes = normalizeBytes(material) || crypto.getRandomValues(new Uint8Array(32));
      if (bytes.byteLength !== 32) throw fail('vault_key_material_invalid');
      version.wrapped_material = await wrap(key.id, 1, bytes);
    }
    await store.insertKey(key);
    await store.insertVersion(version);
    await store.updateKey(key.id, { state: 'active', updated_at: stamp() });
    await audit({ key_id: key.id, account_id: account, actor, event_type: 'key_created', custody_mode: mode, version: 1 });
    return publicKey({ ...key, state: 'active' }, version);
  }

  async function getAuthorizedKey(keyId, principal, action, resource = '*') {
    const key = await store.getKey(keyId);
    if (!key) throw fail('vault_key_not_found');
    authorize(key, principal, action, resource);
    return key;
  }

  async function rotateKey({ keyId, principal, actor = principal } = {}) {
    const key = await getAuthorizedKey(keyId, principal, 'rotate');
    assertState(key, ['active']);
    const nextVersion = Number(key.active_version || 0) + 1;
    const adapter = adapterFor(key);
    const version = { id: idFactory('vkv'), key_id: key.id, account_id: key.account_id, version: nextVersion, status: 'active', created_at: stamp() };
    if (adapter?.rotateKey) {
      const external = await adapter.rotateKey({ key, version: nextVersion });
      version.external_ref = clean(external?.externalRef || external?.external_ref);
    } else if (key.custody_mode === 'hyok' || key.custody_mode === 'xks' || key.custody_mode === 'hsm') {
      throw fail('vault_external_custody_adapter_required');
    } else {
      version.wrapped_material = await wrap(key.id, nextVersion, crypto.getRandomValues(new Uint8Array(32)));
    }
    await store.insertVersion(version);
    await store.updateKey(key.id, { active_version: nextVersion, updated_at: stamp() });
    await audit({ key_id: key.id, account_id: key.account_id, actor, event_type: 'key_rotated', version: nextVersion });
    return publicKey({ ...key, active_version: nextVersion, updated_at: stamp() }, version);
  }

  async function changeState({ keyId, principal, state, actor = principal } = {}) {
    if (!['revoked', 'retired'].includes(state)) throw fail('vault_key_transition_invalid');
    const key = await getAuthorizedKey(keyId, principal, state === 'revoked' ? 'revoke' : 'retire');
    assertState(key, ['active', 'retired']);
    const updated = { state, updated_at: stamp(), ...(state === 'revoked' ? { revoked_at: stamp() } : { retired_at: stamp() }) };
    const adapter = adapterFor(key);
    if (state === 'revoked' && adapter?.revokeKey) await adapter.revokeKey({ key });
    if (state === 'retired' && adapter?.retireKey) await adapter.retireKey({ key });
    await store.updateKey(key.id, updated);
    await audit({ key_id: key.id, account_id: key.account_id, actor, event_type: `key_${state}` });
    return publicKey({ ...key, ...updated });
  }

  async function encrypt({ keyId, principal, plaintext, aad = '', resource = '*', actor = principal } = {}) {
    const key = await getAuthorizedKey(keyId, principal, 'encrypt', resource);
    assertState(key, ['active']);
    const version = await store.getVersion(key.id, Number(key.active_version));
    if (!version) throw fail('vault_key_version_not_found');
    const adapter = adapterFor(key);
    const value = String(plaintext ?? '');
    const ciphertext = adapter?.encrypt
      ? await adapter.encrypt({ key, version, plaintext: value, aad })
      : `v1:${version.version}:${await encryptVaultSecret(await importVaultMasterKey(`v1.${bytesToB64(await unwrap(key.id, version.version, version.wrapped_material))}`), value, String(aad))}`;
    await audit({ key_id: key.id, account_id: key.account_id, actor, event_type: 'key_encrypt', version: version.version });
    return Object.freeze({ key_id: key.id, version: version.version, ciphertext });
  }

  async function decrypt({ keyId, principal, ciphertext, aad = '', version = null, resource = '*', actor = principal } = {}) {
    const key = await getAuthorizedKey(keyId, principal, 'decrypt', resource);
    if (key.state === 'revoked') throw fail('vault_key_revoked');
    const selectedVersion = Number(version || key.active_version);
    const row = await store.getVersion(key.id, selectedVersion);
    if (!row) throw fail('vault_key_version_not_found');
    const adapter = adapterFor(key);
    const value = adapter?.decrypt
      ? await adapter.decrypt({ key, version: row, ciphertext, aad })
      : await decryptVaultSecret(await importVaultMasterKey(`v1.${bytesToB64(await unwrap(key.id, row.version, row.wrapped_material))}`), String(ciphertext).replace(/^v1:\d+:/, ''), String(aad));
    await audit({ key_id: key.id, account_id: key.account_id, actor, event_type: 'key_decrypt', version: row.version });
    return value;
  }

  return Object.freeze({
    createKey,
    rotateKey,
    revokeKey: (input) => changeState({ ...input, state: 'revoked' }),
    retireKey: (input) => changeState({ ...input, state: 'retired' }),
    encrypt,
    decrypt,
    authorize,
    publicKey,
  });
}

export function createMemoryVaultKeyStore() {
  const keys = new Map();
  const versions = new Map();
  const audits = [];
  return Object.freeze({
    async insertKey(key) { keys.set(key.id, structuredClone(key)); },
    async updateKey(keyId, patch) { keys.set(keyId, { ...keys.get(keyId), ...structuredClone(patch) }); },
    async getKey(keyId) { const key = keys.get(keyId); return key ? structuredClone(key) : null; },
    async insertVersion(version) { versions.set(`${version.key_id}:${version.version}`, structuredClone(version)); },
    async getVersion(keyId, version) { const row = versions.get(`${keyId}:${version}`); return row ? structuredClone(row) : null; },
    async appendAudit(event) { audits.push(structuredClone(event)); },
    async listAudit() { return structuredClone(audits); },
  });
}
