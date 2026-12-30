import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cancel, confirm, intro, isCancel, outro, select, text } from '@clack/prompts';
import { collectModelsStatus, modelInventoryRows, inventoryOption } from './models.js';
import { MENU_ROWS } from '../ui/cli/prompt-box.js';
import { getModelRecord, mergeModelReference } from '../models/index.js';
import { detectCliProject, readCliPreferences, writeCliPreferences } from '../lib/cli-preferences.js';
import { readAccountSession } from '../lib/account-session.js';

function stopIfCancelled(value) {
  if (!isCancel(value)) return value;
  cancel('Agent Sam setup cancelled.');
  const error = new Error('setup_cancelled');
  error.code = 'AGENTSAM_SETUP_CANCELLED';
  throw error;
}

function commandExists(command) {
  const probe = process.platform === 'win32' ? ['where', [command]] : ['sh', ['-lc', `command -v ${command}`]];
  return spawnSync(probe[0], probe[1], { stdio: 'ignore' }).status === 0;
}

export function runtimeOptions({ accountConnected = false } = {}) {
  const rows = [{ value: 'local', label: 'Local machine', hint: 'local shell + filesystem · any authorized model provider' }];
  if (accountConnected) {
    rows.push(
      { value: 'remote', label: 'Remote', hint: 'account-connected enrolled runtime' },
      { value: 'sandbox', label: 'Sandbox', hint: 'account-connected isolated runtime' },
    );
  }
  return rows;
}

export function availableShells(env = process.env) {
  const values = [];
  const detected = path.basename(env.SHELL || env.ComSpec || '').trim();
  if (detected) values.push(detected);
  for (const shell of ['zsh', 'bash', 'fish', 'pwsh']) if (!values.includes(shell) && commandExists(shell)) values.push(shell);
  return values.length ? values : ['shell'];
}


const NON_CHAT_MODEL = /(tts|embed|transcrib|banana|imagen|veo|lyria|robotics|whisper|audio|realtime|moderation|dall-e|image|computer[- ]use|deep[- ]research|antigravity)/i;
export function isShellChatModel(model) {
  const c = model?.capabilities || {};
  // Cursor Cloud Agent is a separate orchestration adapter, not a native
  // model inference adapter. Discovery must not imply execution support.
  if (!model || !['openai','meta','anthropic','gemini','xai','grok','cloudflare','ollama'].includes(model.provider)) return false;
  if (c.agent_runtime === false || c.text_output === false || c.embeddings === true || model.metadata?.specialized_output === true) return false;
  if (model.provider === 'openai' && c.agent_runtime !== true) return false;
  if (c.agent_runtime === true || c.chat === true || c.text_output === true) return true;
  return !NON_CHAT_MODEL.test(model.provider_model_id + ' ' + model.label);
}
const PER_PROVIDER_LIMIT = 3;

function modelVersion(label) {
  const m = String(label).match(/(\d+(?:\.\d+)*)/);
  return m ? m[1].split('.').map(Number) : [];
}
function compareVersionArrays(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  return 0;
}
const createdAt = (model) => Date.parse(model.metadata?.created_at || '') || 0;

/**
 * Newest chat-capable model per family (e.g. "Claude Opus"), newest first.
 * Hides embedding/voice/image/preview-only rows and superseded versions.
 */
export function curateModels(models = [], { perProvider = 0 } = {}) {
  const best = new Map();
  for (const model of models) {
    if (NON_CHAT_MODEL.test(`${model.label} ${model.provider_model_id}`)) continue;
    const family = `${model.provider}|${String(model.label).replace(/\d+(?:\.\d+)*/g, '').replace(/\s+/g, ' ').trim().toLowerCase()}`;
    const cur = best.get(family);
    const newer = !cur || compareVersionArrays(modelVersion(model.label), modelVersion(cur.label)) > 0
      || (compareVersionArrays(modelVersion(model.label), modelVersion(cur.label)) === 0 && createdAt(model) > createdAt(cur));
    if (newer) best.set(family, model);
  }
  const sorted = [...best.values()].sort((a, b) => createdAt(b) - createdAt(a));
  if (!perProvider) return sorted;
  const counts = {};
  return sorted.filter((x) => (counts[x.provider] = (counts[x.provider] || 0) + 1) <= perProvider);
}

export function modelOptions(status, { all = false } = {}) {
  const options = [{ value: 'auto', label: 'Automatic', hint: 'runtime chooses from this credential\'s verified inventory', model: null }];
  const rows = modelInventoryRows(status);
  const pool = rows.map(row => row.model).filter(isShellChatModel);
  // The interactive picker uses all=true. Keep the previous curated ranking
  // for automatic selection only; no provider has a UI-specific model cap.
  const shown = all ? pool : curateModels(pool, { perProvider: PER_PROVIDER_LIMIT });
  for (const model of shown) {
    const row = rows.find(entry => entry.model === model);
    if (!row) continue;
    const choice = inventoryOption(row);
    // Keep a compact, distinct provider/model label; terminal width is capped
    // at the prompt boundary, never in the underlying inventory.
    options.push({ ...choice, label: model.provider + ' · ' + (model.label || model.provider_model_id),
      hint: choice.hint.replace('machine key', 'provider verified'), sources: row.sources, model });
  }
  if (!all && pool.length > shown.length) options.push({ value: '__show_all__', label: 'Show all chat models…', model: null });
  options.push({
    value: '__configure_provider__',
    label: '+ Configure an AI Provider',
    hint: 'Manage provider connections and model credentials',
    model: null,
  });
  return options;
}

function resolvedModel(modelPreference, modelSnapshot) {
  if (modelSnapshot?.model_key === modelPreference) return mergeModelReference(modelSnapshot);
  return getModelRecord(modelPreference);
}

export function reasoningOptions(modelPreference, modelSnapshot) {
  const record = resolvedModel(modelPreference, modelSnapshot);
  if (!record) return [{ value: 'auto', label: 'Automatic', hint: 'runtime/provider default' }];
  const providerDefault = record.default_reasoning_effort || 'provider default';
  return [
    { value: 'auto', label: 'Automatic', hint: 'omit reasoning.effort · provider default ' + providerDefault },
    ...[...new Set(record.reasoning_efforts || [])].filter(value => value !== 'auto').map((value) => ({
      value,
      label: value === 'xhigh' ? 'Extra high' : value === 'max' ? 'Max' : value[0].toUpperCase() + value.slice(1),
      hint: value === record.default_reasoning_effort
        ? 'provider default'
        : value === 'low' ? 'lighter reasoning'
        : value === 'max' ? 'highest supported reasoning depth'
        : undefined,
    })),
  ];
}

export function serviceTierOptions(modelPreference, modelSnapshot) {
  const record = resolvedModel(modelPreference, modelSnapshot);
  if (!record) return [{ value: 'default', label: 'Standard', hint: 'default provider processing' }];
  return [...new Set(['default', ...(record.service_tiers || [])])].map((value) => {
    if (value === 'fast') return { value, label: 'Fast', hint: 'provider-supported lower latency; model-specific pricing applies' };
    if (value === 'flex') return { value, label: 'Flex', hint: 'provider-supported lower-cost processing when available' };
    return { value, label: 'Standard', hint: 'standard pricing and latency' };
  });
}

export async function promptModelPreferences(identity, existing, options = {}) {
  let status = { providers: [], availableModels: [], local: { online: false, models: [] } };
  try { status = await (options.collectModelsStatusImpl || collectModelsStatus)({ includeAccount: true, ...(options.modelStatusOptions || {}) }); } catch { /* inventory remains best-effort */ }
  const choose = options.selectImpl || select;
  const models = modelOptions(status, { all: true });
  const initialModel = models.some(row => row.value === existing.modelPreference) ? existing.modelPreference : 'auto';
  const modelPreference = stopIfCancelled(await choose({
    message: 'Choose model · ' + models.filter(row => row.model).length + ' chat models · ↑↓ scroll',
    initialValue: initialModel, maxItems: MENU_ROWS,
    options: models.map(({ model, sources, ...row }) => model ? { ...inventoryOption({ model, sources }), value: row.value } : row),
  }));
  if (modelPreference === '__configure_provider__') {
    const { runProviders } = await import('./providers.js');
    await runProviders([], { interactive: true, ...(options.modelStatusOptions || {}) });
    return promptModelPreferences(identity, existing, options);
  }
  const selected = models.find(row => row.value === modelPreference)?.model || null;
  const modelSnapshot = selected;
  const reasoning = reasoningOptions(modelPreference, modelSnapshot);
  const sameModel = modelPreference === existing.modelPreference;
  const initialReasoning = sameModel && reasoning.some(row => row.value === existing.reasoningEffort) ? existing.reasoningEffort : 'auto';
  const reasoningEffort = reasoning.length > 1 ? stopIfCancelled(await choose({
    message: 'Reasoning · ' + (selected?.label || modelPreference), initialValue: initialReasoning, maxItems: MENU_ROWS, options: reasoning,
  })) : reasoning[0].value;
  const tiers = serviceTierOptions(modelPreference, modelSnapshot);
  const initialTier = sameModel && tiers.some(row => row.value === existing.serviceTier) ? existing.serviceTier : 'default';
  const serviceTier = tiers.length > 1 ? stopIfCancelled(await choose({
    message: 'Processing · ' + (selected?.label || modelPreference), initialValue: initialTier, maxItems: MENU_ROWS, options: tiers,
  })) : tiers[0].value;
  return { modelPreference, modelSnapshot, reasoningEffort, serviceTier };
}

export async function configureCliPreferences({ cwd = process.cwd(), firstRun = false, section = 'all', modelStatusOptions, home, env = process.env } = {}) {
  let identity = detectCliProject(cwd);
  const existing = readCliPreferences(identity.root) || {};
  intro(firstRun ? `You are in ${identity.root}` : section === 'model' ? 'Agent Sam model' : 'Agent Sam settings');

  let trustedDirectory = existing.trustedDirectory === true;
  if (firstRun && !trustedDirectory) {
    trustedDirectory = stopIfCancelled(await confirm({
      message: 'Do you trust the contents of this directory? Project-local instructions, hooks, and execution policy may load.',
      initialValue: false,
    }));
    if (!trustedDirectory) {
      cancel('Directory not trusted. Agent Sam did not load project-local configuration.');
      const error = new Error('directory_not_trusted');
      error.code = 'AGENTSAM_SETUP_CANCELLED';
      throw error;
    }
  }

  const accountConnected = Boolean(readAccountSession({ home, env })?.account_id);
  const runtimes = runtimeOptions({ accountConnected });
  let runtime = runtimes.some((row) => row.value === existing.runtime) ? existing.runtime : 'local';
  let terminal = existing.terminal || availableShells(env)[0];
  if (!firstRun && section === 'all') {
    const projectChoice = stopIfCancelled(await select({
      message: 'Where should Agent Sam work?',
      initialValue: 'current',
      options: [
        { value: 'current', label: `This project · ${identity.project}`, hint: identity.root },
        { value: 'other', label: 'Choose another folder' },
      ],
    }));
    if (projectChoice === 'other') {
      const folder = stopIfCancelled(await text({
        message: 'Project folder', placeholder: identity.root, defaultValue: identity.root,
        validate(value) {
          const resolved = path.resolve(String(value || ''));
          if (!fs.existsSync(resolved)) return 'Folder does not exist';
          if (!fs.statSync(resolved).isDirectory()) return 'Path is not a directory';
        },
      }));
      identity = detectCliProject(path.resolve(String(folder)));
    }
    runtime = stopIfCancelled(await select({
      message: 'Runtime', initialValue: runtime,
      options: runtimes,
    }));
    const shells = availableShells(env);
    terminal = stopIfCancelled(await select({
      message: 'Terminal', initialValue: terminal && shells.includes(terminal) ? terminal : shells[0],
      options: shells.map((shell) => ({ value: shell, label: shell, hint: shell === shells[0] ? 'detected/default' : undefined })),
    }));
  }

  const model = await promptModelPreferences(identity, existing, { modelStatusOptions: { home, env, ...(modelStatusOptions || {}) } });
  const preferences = writeCliPreferences(identity.root, { trustedDirectory, runtime, terminal, ...model });
  outro(`Ready · ${identity.project}`);
  return { identity, preferences };
}
