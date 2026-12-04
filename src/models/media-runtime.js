/**
 * Account-owned model selection and media execution routing.
 *
 * The host supplies only an authenticated account-model access port. Its
 * inventory must identify studio_vault/mixed credential scope and vault-backed
 * model rows. The SDK owns capability filtering, model selection, provider-adapter dispatch and
 * output normalization. No machine .env fallback or provider-specific host
 * callback is used here.
 */
import { createOpenAIImageGenerationAdapter } from '../providers/openai-media.js';

export const MEDIA_MODEL_CAPABILITIES = Object.freeze({
  image: 'image_generation',
  '3d': '3d_generation',
  video: 'video_generation',
});

const DEFAULT_MEDIA_ADAPTERS = new Map([
  ['openai', Object.freeze({ image: createOpenAIImageGenerationAdapter })],
]);

function fail(code, details = {}) {
  const error = new Error(code);
  error.code = code;
  Object.assign(error, details);
  throw error;
}

function modelId(model = {}) {
  return String(model.model_id || model.provider_model_id || '').trim();
}

function modelSelectorValues(model = {}) {
  const id = modelId(model);
  const provider = String(model.provider || '').trim().toLowerCase();
  return new Set([
    String(model.model_key || '').trim(),
    id,
    provider && id ? `${provider}:${id}` : '',
  ].filter(Boolean));
}

function inventoryRoot(inventory) {
  return inventory?.inventory && typeof inventory.inventory === 'object' ? inventory.inventory : inventory;
}

function inventoryModels(inventory) {
  const root = inventoryRoot(inventory);
  return Array.isArray(root?.availableModels) ? root.availableModels : [];
}

const ACCOUNT_CREDENTIAL_SOURCES = new Set(['user_vault', 'studio_vault', 'account_vault']);

function isAccountOwnedModel(inventory, model) {
  const root = inventoryRoot(inventory);
  const plane = String(root?.credential_plane || '').toLowerCase();
  const source = String(model?.credential_source || '').toLowerCase();
  // Account-owned models must be tied to an account vault credential.
  // Mixed inventories are filtered per model so platform/machine keys never leak in.
  if (!model?.credential_id) return false;
  if (plane === 'studio_vault') return !source || ACCOUNT_CREDENTIAL_SOURCES.has(source);
  if (plane === 'mixed') return ACCOUNT_CREDENTIAL_SOURCES.has(source);
  return false;
}

/** Only visible, available models backed by this account's vault qualify. */
export function listAccountModelsForMedia(inventory, mediaType) {
  const capability = MEDIA_MODEL_CAPABILITIES[mediaType];
  if (!capability) fail('unsupported_media_model_type', { mediaType });
  return inventoryModels(inventory).filter((model) =>
    isAccountOwnedModel(inventory, model)
    && model?.availability === 'available'
    && model.visible !== false
    && model.capabilities?.[capability] === true
    && String(model.provider || '').trim().length > 0
    && modelId(model).length > 0,
  );
}

/**
 * Resolve a model only from the account inventory. Never falls back to the
 * static SDK catalog or a machine-local provider credential.
 */
export function resolveAccountModelForMedia(inventory, mediaType, selector = null) {
  const candidates = listAccountModelsForMedia(inventory, mediaType);
  const safeCandidates = candidates.map((model) => ({
    provider: model.provider,
    model_id: modelId(model),
    model_key: model.model_key || null,
    label: model.label || modelId(model),
  }));
  if (!candidates.length) {
    fail('account_model_unavailable_for_media_capability', { mediaType, candidates: [] });
  }

  const requested = String(selector || '').trim();
  if (requested) {
    const selected = candidates.find((model) => modelSelectorValues(model).has(requested));
    if (!selected) {
      fail('account_model_not_available_for_media_capability', {
        mediaType, requestedModel: requested, candidates: safeCandidates,
      });
    }
    return selected;
  }

  const preferred = candidates.filter((model) => model.is_default === true || model.preferred === true);
  if (preferred.length === 1) return preferred[0];
  if (candidates.length === 1) return candidates[0];
  fail('account_model_selection_required', { mediaType, candidates: safeCandidates });
}

function adapterFactoryFor(adapters, provider, mediaType) {
  const row = adapters instanceof Map ? adapters.get(provider) : adapters?.[provider];
  if (typeof row === 'function') return row;
  const factory = row?.[mediaType];
  return typeof factory === 'function' ? factory : null;
}

/**
 * Create a model-driven media runtime. `accountModelAccess` is a portable host
 * port with listAvailableModels({accountId}) and resolveCredential({...}).
 */
export function createAccountModelRuntime({
  accountModelAccess,
  adapters = DEFAULT_MEDIA_ADAPTERS,
  fetchImpl = fetch,
} = {}) {
  if (typeof accountModelAccess?.listAvailableModels !== 'function'
      || typeof accountModelAccess?.resolveCredential !== 'function') {
    throw new TypeError('account_model_access_port_required');
  }

  async function loadInventory(accountId) {
    if (!accountId) fail('trusted_execution_identity_required');
    const inventory = await accountModelAccess.listAvailableModels({ accountId });
    if (!inventory || inventory.ok === false) {
      fail(inventory?.error || 'account_model_inventory_unavailable');
    }
    const inventoryAccountId = inventory.accountId || inventory.account_id || inventoryRoot(inventory)?.accountId || inventoryRoot(inventory)?.account_id;
    if (!inventoryAccountId || String(inventoryAccountId) !== String(accountId)) {
      fail('account_model_inventory_scope_mismatch');
    }
    return inventory;
  }

  async function listModels({ accountId, mediaType } = {}) {
    const inventory = await loadInventory(accountId);
    const capability = MEDIA_MODEL_CAPABILITIES[mediaType];
    if (!capability) fail('unsupported_media_model_type', { mediaType });
    return listAccountModelsForMedia(inventory, mediaType).map((model) => ({
      provider: model.provider,
      model_id: modelId(model),
      model_key: model.model_key || null,
      label: model.label || modelId(model),
      capability,
      adapter_available: Boolean(adapterFactoryFor(adapters, String(model.provider).toLowerCase(), mediaType)),
    }));
  }

  async function generate({ accountId, mediaType, model: selector, input = {}, signal } = {}) {
    const capability = MEDIA_MODEL_CAPABILITIES[mediaType];
    if (!capability) fail('unsupported_media_model_type', { mediaType });
    const inventory = await loadInventory(accountId);
    const selected = resolveAccountModelForMedia(inventory, mediaType, selector);
    const provider = String(selected.provider).trim().toLowerCase();
    const adapterFactory = adapterFactoryFor(adapters, provider, mediaType);
    if (!adapterFactory) {
      fail('account_model_provider_adapter_unavailable', {
        mediaType, provider, model: modelId(selected),
      });
    }

    const credential = await accountModelAccess.resolveCredential({
      accountId,
      provider,
      credentialId: selected.credential_id || null,
      modelId: modelId(selected),
    });
    if (!credential || typeof credential.value !== 'string' || !credential.value.trim()) {
      fail('account_provider_credential_unavailable', { provider, credentialId: selected.credential_id || null });
    }
    const credentialAccountId = credential.accountId || credential.account_id;
    if (!credentialAccountId || String(credentialAccountId) !== String(accountId)) {
      fail('account_provider_credential_scope_mismatch');
    }
    if (!credential.provider || String(credential.provider).toLowerCase() !== provider) {
      fail('account_provider_credential_provider_mismatch');
    }

    const modelRecord = {
      ...selected,
      provider,
      provider_model_id: modelId(selected),
      capabilities: { ...(selected.capabilities || {}) },
    };
    const adapter = await adapterFactory({ model: modelRecord, credential, fetchImpl });
    if (typeof adapter?.generate !== 'function') {
      fail('media_model_adapter_generate_unavailable', { provider, mediaType });
    }
    const result = await adapter.generate({
      accountId,
      mediaType,
      model: modelRecord,
      input,
      signal,
    });
    if (!result || result.ok === false) fail(result?.error || 'media_model_generation_failed');
    return {
      ...result,
      ok: true,
      mediaType,
      capability,
      provider,
      model: modelRecord.provider_model_id,
      modelKey: modelRecord.model_key || null,
    };
  }

  return Object.freeze({ listModels, generate });
}
