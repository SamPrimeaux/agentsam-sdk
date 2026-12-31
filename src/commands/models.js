import pc from 'picocolors';
import { isCancel, select } from '@clack/prompts';
import { fitVisible, visibleWidth } from '../ui/cli/terminal.js';
import { MENU_ROWS } from '../ui/cli/prompt-box.js';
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

// Provider error bodies may echo credentials (even masked fragments), headers,
// or long URLs. Report bounded categories rather than upstream message text.
export function modelDiscoveryIssue(error) {
  const text = String(error || '');
  if (!text) return null;
  if (['provider plan does not include this feature', 'credential rejected — check agentsam providers', 'provider rate limit — retry later', 'provider unreachable — retry or check connection', 'credential unavailable', 'provider discovery failed — check agentsam providers'].includes(text)) return text;
  if (/cloud agent.*(?:not available|free|upgrade)|subscription|upgrade to pro/i.test(text)) return 'provider plan does not include this feature';
  if (/incorrect api key|invalid[_ -]?(?:api[_ -]?)?key|unauthoriz|forbidden|\b(?:401|403)\b|credential.*reject/i.test(text)) return 'credential rejected — check agentsam providers';
  if (/rate.limit|\b429\b/i.test(text)) return 'provider rate limit — retry later';
  if (/timeout|abort|network|fetch failed|offline|ECONNREFUSED/i.test(text)) return 'provider unreachable — retry or check connection';
  if (/credential unavailable|not.configured/i.test(text)) return 'credential unavailable';
  return 'provider discovery failed — check agentsam providers';
}

function providerSummary(result = {}) {
  return {
    attempted: result.attempted === true,
    ok: result.ok === true,
    error: modelDiscoveryIssue(result.error),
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
    || ((providerId) => resolveProviderCredential(providerId, { env, home: options.home, disableOsStore: options.disableOsStore }));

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
      credentialError: modelDiscoveryIssue(credential?.error),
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
          : { ok: false, error: modelDiscoveryIssue(result.error) || 'account_inventory_unavailable', status: result.status || 0 })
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
      error: modelDiscoveryIssue(ollama.error),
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

/** One row per distinct provider/model identity; keep both discovery sources
 * visible without conflating machine credentials and account authorization. */
export function modelInventoryRows(status = {}) {
  const entries = new Map();
  const add = (model, source) => {
    if (!model?.model_key || !model?.provider_model_id) return;
    const previous = entries.get(model.model_key);
    if (previous) { if (!previous.sources.includes(source)) previous.sources.push(source); return; }
    entries.set(model.model_key, { model, sources: [source] });
  };
  for (const model of status.availableModels || Object.values(status.providerModels || {}).flat()) add(model, 'machine key');
  if (status.accountInventory?.ok) {
    for (const model of status.accountInventory.availableModels || []) add(model, 'account vault');
  }
  if (status.local?.online) {
    for (const row of status.local.models || []) {
      if (!row?.name) continue;
      add({ model_key: 'ollama:' + row.name, provider: 'ollama', provider_model_id: row.name, label: row.name,
        availability: 'available', availability_source: 'local_runtime', context_window: null, context_window_source: 'unknown',
        reasoning_efforts: ['auto'], service_tiers: ['default'], capabilities: { chat: row.name !== status.local.embedModel && !/(embed|rerank)/i.test(row.name), embeddings: row.name === status.local.embedModel || /(embed|rerank)/i.test(row.name) } }, 'on-device');
    }
  }
  return [...entries.values()];
}

export function modelInventoryHint(row) {
  const model = row.model;
  const context = contextLabel(model) + (model.context_window_source === 'sdk_reference' && Number(model.context_window) > 0 ? ' ref' : '');
  return [row.sources.join(' + '), context,
    (model.reasoning_efforts || []).some(value => value !== 'auto') ? 'reasoning' : null].filter(Boolean).join(' · ');
}

export function inventoryOption(row, cols = process.stdout.columns || 100) {
  const model = row.model;
  const label = fitVisible(model.provider + ' · ' + (model.label || model.provider_model_id), Math.max(12, Math.floor(cols * 0.49)));
  const hint = fitVisible(modelInventoryHint(row), Math.max(0, cols - visibleWidth(label) - 12));
  return { value: model.model_key, label, hint };
}

export function renderModelsStatus(status, { includeModels = true } = {}) {
  const lines = ['', '  ' + pc.bold('AgentSam · Models'), '  Model access is independent of where your tools execute.', ''];
  for (const provider of status.providers || []) {
    const discovery = status.discovery?.[provider.id];
    const detail = !provider.configured
      ? provider.credentialError ? 'credential blocked' : 'not configured'
      : discovery?.attempted
        ? discovery.ok ? discovery.returnedModelCount + ' models' : modelDiscoveryIssue(discovery.error) || 'discovery failed'
        : 'credential configured';
    lines.push('  ' + statusMark(discovery?.ok === true) + '  ' + pc.cyan(provider.label) + ' · ' + detail);
  }
  const account = status.accountInventory;
  const all = modelInventoryRows(status);
  if (account?.ok) {
    lines.push('', '  ' + pc.bold('Account vault') + ' · ' + (account.availableModels || []).length + ' models');
    for (const provider of account.providers || []) {
      const models = (account.availableModels || []).filter(m => m.provider === provider.id);
      if (provider.configured || models.length) lines.push('    ' + provider.label + ' · ' + models.length + ' models');
    }
    lines.push('    Account-vault discovery is separate from machine-local credentials.');
  } else if (account && account.ok === false) lines.push('', '  Account vault · unavailable');
  lines.push('  ' + statusMark(status.local?.online) + '  Ollama · ' + (status.local?.online ? 'on-device' : 'offline'));
  lines.push('', '  ' + pc.bold(all.length + ' distinct available models'));
  if (includeModels) {
    for (const row of all) lines.push('    ' + row.model.provider + ' · ' + (row.model.label || row.model.provider_model_id) + (row.model.label && row.model.label !== row.model.provider_model_id ? ' (' + row.model.provider_model_id + ')' : '') + ' · ' + modelInventoryHint(row));
  }
  if (!all.length && (status.providers || []).some(p => !p.configured)) {
    lines.push('  Tip: Select your preferred provider to continue, or run agentsam providers.');
  }
  lines.push('', '  /model selects a chat model. agentsam models --json exports the inventory.', '');
  return lines.join('\n');
}

/** Read-only model catalog with the same eight-row viewport as slash commands. */
export async function browseModels(status, options = {}) {
  const rows = modelInventoryRows(status);
  if (!rows.length) return;
  const choose = options.selectImpl || select;
  const selected = await choose({
    message: 'Browse ' + rows.length + ' models · ↑↓ scroll · Enter details · Esc close',
    maxItems: MENU_ROWS,
    options: rows.map(row => inventoryOption(row, options.cols)),
  });
  if (isCancel(selected)) return;
  const row = rows.find(row => row.model.model_key === selected);
  if (!row) return;
  const write = options.write || process.stdout.write.bind(process.stdout);
  const model = row.model;
  writeLine(write, '  ' + model.model_key + ' · ' + modelInventoryHint(row));
  if (model.reasoning_efforts?.some(value => value !== 'auto')) writeLine(write, '  Reasoning: ' + model.reasoning_efforts.filter(value => value !== 'auto').join(', '));
  writeLine(write, '  Read-only inventory. Use /model to change the active model.');
}

export async function runModels(argv = [], options = {}) {
  if (argv.some((arg) => arg === '--help' || arg === '-h')) {
    const text = [
      'agentsam models             Browse verified models (eight rows in a terminal)',
      'agentsam models --all       Print the full inventory',
      'agentsam models --json      Export model metadata',
      'agentsam models --setup     Configure a provider',
      'agentsam models --local-only  Exclude account-vault inventory',
      'agentsam models --no-discover  Skip provider discovery',
      '',
      'List models verified with machine credentials and, when signed in, the account-vault inventory from the AgentSam Worker.',
      'Account-vault model metadata is separate from machine-local credentials; secrets are never returned to the CLI.',
      'Context/output limits are provider-derived when exposed; otherwise AgentSam reports unknown or a clearly-labeled SDK reference.',
      '',
    ].join('\n');
    (options.write || process.stdout.write.bind(process.stdout))(text);
    return;
  }

  const allowed = new Set(['--json', '--no-discover', '--setup', '--local-only', '--all']);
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
  const browse = (options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY)) && !argv.includes('--all');
  write(renderModelsStatus(status, { includeModels: !browse }));

  const allUnconfigured = status.providers.every((p) => !p.configured);
  const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (interactive && (argv.includes('--setup') || (allUnconfigured && !modelInventoryRows(status).length))) {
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
        write(renderModelsStatus(updated, { includeModels: !browse }));
        if (browse) await browseModels(updated, options);
        return updated;
      }
    }
  }

  if (browse) await browseModels(status, options);
  return status;
}
