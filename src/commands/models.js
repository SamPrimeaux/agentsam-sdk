import pc from 'picocolors';
import { isCancel, select } from '@clack/prompts';
import { probeOllama, resolveOllamaConfig } from './ollama.js';
import { listModelCatalog } from '../models/catalog.js';
import { discoverProviderModels } from '../models/discovery.js';
import { resolveProviderCredential } from '../lib/provider-credentials.js';
import { getAccountModelInventory } from './account-model-inventory.js';
import { providerChoices, promptAndConfigureProvider } from './providers.js';
import {
  WORKERS_AI_CURATED_MODEL_IDS,
  filterWorkersAiCurated,
  sanitizeInventoryForClient,
} from '../models/inventory-core.js';

export { WORKERS_AI_CURATED_MODEL_IDS, filterWorkersAiCurated, sanitizeInventoryForClient };

export const API_PROVIDERS = Object.freeze([
  { id: 'openai', label: 'OpenAI', credential: 'OPENAI_API_KEY' },
  { id: 'meta', label: 'Meta Model API (Muse)', credential: 'MODEL_API_KEY' },
  { id: 'anthropic', label: 'Anthropic', credential: 'ANTHROPIC_API_KEY' },
  { id: 'gemini', label: 'Gemini', credential: 'GEMINI_API_KEY' },
  { id: 'xai', label: 'Grok / xAI', credential: 'XAI_API_KEY' },
  { id: 'cursor', label: 'Cursor', credential: 'CURSOR_API_KEY' },
  { id: 'cloudflare', label: 'Cloudflare', credential: 'CLOUDFLARE_API_TOKEN' },
]);

function clean(value) { return value == null ? '' : String(value).trim(); }

function emptyDiscovery() {
  return { attempted: false, ok: false, models: [], error: null };
}

function providerSummary(result = {}) {
  return {
    attempted: result.attempted === true,
    ok: result.ok === true,
    error: result.error || null,
    returnedModelCount: Array.isArray(result.models) ? result.models.length : 0,
  };
}

function mergeStaticFallbacks(discovered = []) {
  const byKey = new Map(discovered.map((row) => [row.model_key, row]));
  const out = [...discovered];
  for (const record of listModelCatalog()) {
    if (byKey.has(record.model_key)) continue;
    out.push({
      model_key: record.model_key,
      provider: record.provider,
      provider_model_id: record.provider_model_id,
      label: record.label,
      availability: 'unverified',
      availability_source: 'sdk_reference',
      context_window: record.context_window,
      context_window_source: 'sdk_reference',
      max_output_tokens: record.max_output_tokens,
      max_output_tokens_source: 'sdk_reference',
      reasoning_efforts: [...record.reasoning_efforts],
      service_tiers: [...record.service_tiers],
      capabilities: { ...record.capabilities },
      pricing: record.pricing || null,
      context_policy: record.context_policy || null,
      batch: record.batch || null,
      source: record.source || null,
    });
  }
  return out;
}

/**
 * Build credential-scoped model inventory.
 *
 * @param {object} [options]
 * @param {Record<string, string>} [options.env]
 * @param {string} [options.home]
 * @param {boolean} [options.discoverRemote]
 * @param {'machine'|'studio_vault'|'mixed'} [options.credentialPlane]
 * @param {(providerId: string) => Promise<object|null>|object|null} [options.resolveCredential]
 *   Injected resolver (Studio vault). When omitted, uses machine env.d / process env.
 * @param {boolean} [options.curateWorkersAi] default true — intersect Cloudflare models with curated allowlist
 * @param {boolean} [options.includeLocal] default true — probe Ollama (machine plane only by default)
 */
export async function collectModelsStatus(options = {}) {
  const env = options.env || process.env;
  const ollamaFetchImpl = options.fetchImpl || fetch;
  const providerFetchImpl = options.providerFetchImpl || fetch;
  const credentialPlane = options.credentialPlane || (options.resolveCredential ? 'studio_vault' : 'machine');
  const includeLocal = options.includeLocal ?? credentialPlane === 'machine';
  const curateWorkersAi = options.curateWorkersAi !== false;

  const resolveCredential = options.resolveCredential
    || ((providerId) => resolveProviderCredential(providerId, { env, home: options.home }));

  const credentials = new Map();
  for (const provider of API_PROVIDERS) {
    credentials.set(provider.id, await resolveCredential(provider.id));
  }

  const providers = API_PROVIDERS.map((provider) => {
    const credential = credentials.get(provider.id);
    return {
      ...provider,
      configured: credential?.configured === true,
      source: credential?.source || null,
      credentialError: credential?.error || null,
    };
  });

  const shouldDiscover = options.discoverRemote !== false;
  const accountInventoryPromise = options.accountInventory
    ? Promise.resolve(options.accountInventory)
    : options.includeAccount === true
      ? getAccountModelInventory({
          home: options.home,
          env,
          root: options.root,
          fetchImpl: options.accountFetchImpl || fetch,
          authority: options.accountAuthority,
          resolveAuthority: options.resolveAccountAuthority,
          timeoutMs: options.accountTimeoutMs,
        }).then((result) => result.ok
          ? { ok: true, source: result.source, ...(result.inventory || {}) }
          : { ok: false, error: result.error || 'account_inventory_unavailable', status: result.status || 0 })
      : Promise.resolve(null);
  const discovery = {};
  const providerModels = {};

  await Promise.all(API_PROVIDERS.map(async (provider) => {
    const credential = credentials.get(provider.id);
    let result = shouldDiscover && credential?.configured
      ? await discoverProviderModels(provider.id, credential, { fetchImpl: providerFetchImpl })
      : emptyDiscovery();
    if (provider.id === 'cloudflare' && result.ok && curateWorkersAi) {
      const curated = filterWorkersAiCurated(result.models || [], { curated: true });
      result = {
        ...result,
        models: curated,
        returnedModelCount: curated.length,
        curation: 'agentsam_workers_ai_allowlist',
      };
    }
    discovery[provider.id] = providerSummary(result);
    if (result.curation) discovery[provider.id].curation = result.curation;
    providerModels[provider.id] = result.models || [];
  }));

  const discovered = Object.values(providerModels).flat();
  const exactAvailable = discovered.filter((row) => row.availability === 'available');
  const catalogModels = mergeStaticFallbacks(discovered);

  let local = {
    provider: 'ollama',
    configured: false,
    online: false,
    endpoint: null,
    chatModel: null,
    embedModel: null,
    models: [],
    error: null,
  };
  if (includeLocal) {
    const ollamaConfig = resolveOllamaConfig({}, env);
    const ollama = await probeOllama(ollamaConfig, ollamaFetchImpl);
    local = {
      provider: 'ollama',
      configured: ollama.online,
      online: ollama.online,
      endpoint: ollama.endpoint,
      chatModel: ollamaConfig.model,
      embedModel: ollamaConfig.embedModel,
      models: ollama.models || [],
      error: ollama.error || null,
    };
  }

  const accountInventory = await accountInventoryPromise;
  return {
    schemaVersion: 'agentsam-model-inventory-v3',
    generatedAt: new Date().toISOString(),
    authority: 'per_credential_provider_discovery',
    credential_plane: credentialPlane,
    providers,
    discovery,
    providerModels,
    catalogModels,
    availableModels: exactAvailable,
    local,
    accountInventory,
  };
}

function statusMark(ok) { return ok ? pc.green('●') : pc.dim('○'); }
function writeLine(write, value = '') { write(`${value}\n`); }
function contextLabel(model) {
  const value = Number(model?.context_window);
  if (!Number.isFinite(value) || value <= 0) return 'ctx unknown';
  return `ctx ${Math.round(value / 1000).toLocaleString('en-US')}k`;
}

export function renderModelsStatus(status) {
  const lines = [];
  lines.push('');
  lines.push(`  ${pc.bold('Agent Sam · models')}`);
  lines.push(`  ${pc.dim('Availability is verified with this machine\'s own provider credentials. Limits are provider-derived when exposed; otherwise marked unknown/reference.')}`);
  lines.push('');

  for (const provider of status.providers) {
    const state = provider.configured
      ? pc.green('configured')
      : pc.dim(provider.credentialError ? 'blocked' : 'not configured');
    const discovery = status.discovery?.[provider.id];
    const detail = provider.configured
      ? discovery?.attempted
        ? discovery.ok
          ? `${discovery.returnedModelCount} account-visible models`
          : `discovery failed · ${discovery.error || 'unknown error'}`
        : `credential available · ${provider.source || 'runtime'}`
      : provider.credentialError
        ? `${provider.credential} · ${provider.credentialError}`
        : provider.credential;
    lines.push(`  ${statusMark(provider.configured)}  ${pc.cyan(provider.label.padEnd(12))} ${state.padEnd(20)} ${pc.dim(detail)}`);
  }

  for (const provider of API_PROVIDERS) {
    const models = status.providerModels?.[provider.id] || [];
    if (!models.length) continue;
    lines.push('');
    lines.push(`  ${pc.dim(`${provider.label} · provider-verified for this credential`)}`);
    const visible = models.slice(0, 30);
    for (const model of visible) {
      const source = model.context_window_source === 'provider_api'
        ? contextLabel(model)
        : model.context_window_source === 'sdk_reference'
          ? `${contextLabel(model)} · reference`
          : 'ctx unknown';
      lines.push(`    ${pc.green('•')} ${model.provider_model_id} ${pc.dim('· ' + source)}`);
    }
    if (models.length > visible.length) lines.push(`    ${pc.dim(`… ${models.length - visible.length} more`)}`);
  }

  const account = status.accountInventory;
  if (account?.ok) {
    const accountModels = Array.isArray(account.availableModels) ? account.availableModels : [];
    lines.push('');
    lines.push('  ' + pc.bold('Account vault') + ' ' + pc.dim('· ' + accountModels.length + ' available models'));
    for (const provider of account.providers || []) {
      const models = account.providerModels?.[provider.id]
        || accountModels.filter((model) => model.provider === provider.id);
      if (!provider.configured && !models.length) continue;
      lines.push('    ' + pc.cyan(provider.label || provider.id) + ' ' + pc.dim('· ' + models.length + ' models'));
      if (models.length) {
        const labels = models.slice(0, 4).map((model) => model.label || model.provider_model_id || model.model_key);
        lines.push('      ' + pc.dim(labels.join(' · ')));
      }
    }
    lines.push('    ' + pc.dim('Account credentials stay in the AgentSam Worker vault; this list is separate from machine-local credentials.'));
  } else if (account && account.ok === false) {
    lines.push('');
    lines.push('  ' + pc.bold('Account vault') + ' ' + pc.dim('· unavailable · ' + (account.error || 'not connected')));
  }

  const local = status.local;
  const localState = local.online ? pc.green('online') : pc.dim('offline');
  lines.push('');
  lines.push(`  ${statusMark(local.online)}  ${pc.cyan('Ollama'.padEnd(12))} ${localState.padEnd(20)} ${pc.dim('local only')}`);
  if (local.online) {
    const names = local.models.map((row) => row.name).filter(Boolean);
    for (const name of names.slice(0, 30)) lines.push(`    ${pc.green('•')} ${name}`);
    if (names.length > 30) lines.push(`    ${pc.dim(`… ${names.length - 30} more`)}`);
  }

  const unconfiguredCount = status.providers.filter((p) => !p.configured).length;
  const accountHasModels = Boolean(status.accountInventory?.ok && status.accountInventory.availableModels?.length);
  if (unconfiguredCount > 0 && !accountHasModels) {
    lines.push(`  ${pc.yellow('Tip:')} Select your preferred provider to continue, or run 'agentsam providers'.`);
  }
  lines.push('');
  lines.push(`  ${pc.dim('Use /model inside Agent Sam. The picker is built from the models visible to your own connected provider credentials.')}`);
  lines.push('');
  return lines.join('\n');
}

export async function runModels(argv = [], options = {}) {
  if (argv.some((arg) => arg === '--help' || arg === '-h')) {
    const text = [
      'agentsam models [--json] [--no-discover] [--setup] [--local-only]',
      '',
      'List models verified with machine credentials and, when signed in, the account-vault inventory from the AgentSam Worker.',
      'Account-vault model metadata is separate from machine-local credentials; secrets are never returned to the CLI.',
      'Context/output limits are provider-derived when exposed; otherwise AgentSam reports unknown or a clearly-labeled SDK reference.',
      '',
    ].join('\n');
    (options.write || process.stdout.write.bind(process.stdout))(text);
    return;
  }

  const allowed = new Set(['--json', '--no-discover', '--setup', '--local-only']);
  const unknown = argv.filter((arg) => !allowed.has(arg));
  if (unknown.length) throw new Error(`unknown models option: ${unknown[0]}`);

  const status = await collectModelsStatus({
    ...options,
    discoverRemote: !argv.includes('--no-discover'),
    includeAccount: !argv.includes('--local-only'),
  });
  const write = options.write || ((text) => process.stdout.write(text));
  if (argv.includes('--json')) {
    writeLine(write, JSON.stringify(status, null, 2));
    return status;
  }
  write(renderModelsStatus(status));

  const allUnconfigured = status.providers.every((p) => !p.configured);
  const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (interactive && (argv.includes('--setup') || allUnconfigured)) {
    const promptSelect = options.selectImpl || select;
    const choices = [
      ...providerChoices(options),
      { value: '__skip__', label: 'Skip / Continue', hint: 'set up provider credentials later' },
    ];
    const choice = await promptSelect({
      message: 'Tip: Select your preferred provider to continue',
      options: choices,
    });
    if (!isCancel(choice) && choice !== '__skip__') {
      const result = await promptAndConfigureProvider(choice, options);
      if (result?.saved) {
        const updated = await collectModelsStatus({
          ...options,
          discoverRemote: !argv.includes('--no-discover'),
          includeAccount: !argv.includes('--local-only'),
        });
        write(renderModelsStatus(updated));
        return updated;
      }
    }
  }

  return status;
}
