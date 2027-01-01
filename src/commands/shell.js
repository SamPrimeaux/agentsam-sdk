import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getCliCommand } from '../cli/command-catalog.js';
import { confirm, isCancel, select } from '@clack/prompts';
import { SLASH_COMMANDS, SHELL_PHASES, groupSlashCommands, skillSlashCommands } from '../lib/slash-commands.js';
import { installPromptBox, renderInputPrompt, MENU_ROWS } from '../ui/cli/prompt-box.js';
import { runContext } from './context.js';
import { runDb } from './db.js';
import { runDeploy } from './deploy.js';
import { runStatus } from './status.js';
import { collectModelsStatus, modelDiscoveryIssue, runModels } from './models.js';
import { runProviders } from './providers.js';
import { configureCliPreferences, modelOptions, reasoningOptions } from './preferences.js';
import { runCloudflare } from './cloudflare.js';
import { runConnections } from './connections.js';
import { runRc } from './rc.js';
import { runTunnel } from './tunnel.js';
import { probeOllamaModel, resolveOllamaConfig } from './ollama.js';
import { createInlineActivity } from '../ui/cli/activity.js';
import { createCliRuntimePresenter } from '../ui/cli/runtime-events.js';
import { renderCliFooter, renderDiffPreview, renderUsagePanel } from '../ui/cli/footer.js';
import { consentOptions, identityLine } from '../ui/cli/terminal.js';
import { renderCliError } from '../../packages/agentsam-errors/src/cli.js';
import { diagnosticFromError, renderDiagnosticError, usageError, processError } from '../errors/index.js';
import { createToolError } from '@inneranimalmedia/agentsam-errors';
import { getModelRecord, mergeModelReference, resolveProviderPricing } from '../models/index.js';
import { discoverProviderModels } from '../models/discovery.js';
import { detectCliProject, findCliProjectRoot, readCliPreferences, updateCliPreferences } from '../lib/cli-preferences.js';
import { buildContextEconomicsReport, renderContextEconomics } from './context-economics.js';
import { createProviderAdapter } from '../providers/index.js';
import { supportsImageInput, supportsAudioInput } from '../providers/multimodal-input.js';
import { createCapabilityAdapter, runResponsesAgent, resolveAgentProfile } from '../agent/index.js';
import { createMcpD1Bridge } from '../capabilities/mcp-d1-bridge.js';
import { primetech, EMPTY_PROCEDURE_CATALOG } from '../plugins/primetech-optional.js';
import { createShellSamAdapter, resolveShellSamIdentity } from '../sam/shell-host.js';
import { preparedTurnOne, saveTurnOneLocally } from '../registry/turn-one.js';
import { resolveProviderCredential } from '../lib/provider-credentials.js';
import { getAccountModelInventory, getAccountProviderCredential } from './account-model-inventory.js';
import { createLocalSession, loadScopedLocalSession, resolveSessionStorageRoot, saveLocalSession, localSessionElapsedMs, loadSessionContinuation, flushLocalSessionOutbox, recordLocalSessionTerminal } from '../lib/local-sessions.js';
import { runtimeDatabasePath } from '../local/runtime-store.js';
import { executionApprovalRoute, grantExecutionApproval } from '../lib/execution-approvals.js';
import { runWhoami } from './whoami.js';
import { runCredentials } from './credentials.js';
import { runCheatSheet } from './cheat-sheet.js';
import { createProjectHookRuntime, runHooks } from './hooks.js';
import pkg from '../../package.json' with { type: 'json' };
import { runLogin, runLogout } from './account-auth.js';
import { runHelp } from '../ui/cli/help.js';
import { hydrateSecureCredentials } from '../security/local-vault.js';
import { readAccountSession } from '../lib/account-session.js';
import { hasSpendLimit } from '../agent/spend-control.js';
import { createCliSpendController } from '../agent/cli-spend-control.js';
import { startRuntimeRun, finishRuntimeRun, recordRuntimeCompaction } from '../local/runtime-store.js';
import { tryResolveGitContext } from '../../packages/agentsam-repository/src/git-context.js';
import { syncWorkspaceStateToD1, readWorkspaceStateFromD1 } from '../../packages/agentsam-repository/src/workspace-state.js';
import { syncGitCommitsToD1 } from '../../packages/agentsam-repository/src/work-tracking.js';
import { runGoap } from './goap.js';
import { runPlan } from './plan.js';
import { SkillRegistry, SkillRuntime, SkillContentResolver } from '../skills/index.js';
import { resolveExecutionSkill } from '../skills/runtime.js';
import {
  presentAgentSamInteraction,
  handleSkillInteractionChoice,
} from './interaction-clack.js';

function writeLine(write, value = '') { write(`${value}\n`); }

export function compactCwd(value, home = process.env.HOME || process.env.USERPROFILE || '') {
  const cwd = path.resolve(value);
  const resolvedHome = home ? path.resolve(home) : '';
  if (!resolvedHome) return cwd;
  if (cwd === resolvedHome) return '~';
  return cwd.startsWith(`${resolvedHome}${path.sep}`) ? `~${cwd.slice(resolvedHome.length)}` : cwd;
}

export function shellUsername(env = process.env) {
  const fromEnv = String(env.USER || env.USERNAME || '').trim();
  if (fromEnv) return fromEnv;
  try { return String(os.userInfo().username || '').trim() || 'user'; }
  catch { return 'user'; }
}

export function renderShellPrompt(cwd, env = process.env) {
  return `${shellUsername(env)} ${compactCwd(cwd, env.HOME || env.USERPROFILE || '')} > `;
}

export const PASTE_COLLAPSE_LINE_THRESHOLD = 5;
export const PASTE_COLLAPSE_CHAR_THRESHOLD = 300;
const BRACKETED_PASTE_START = '\x1b[200~';
const BRACKETED_PASTE_END = '\x1b[201~';
const BRACKETED_PASTE_ENABLE = '\x1b[?2004h';
const BRACKETED_PASTE_DISABLE = '\x1b[?2004l';

export function countPasteLines(text) {
  const source = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!source) return 0;
  const parts = source.split('\n');
  if (parts[parts.length - 1] === '') parts.pop();
  return Math.max(parts.length, source ? 1 : 0);
}

export function shouldCollapsePaste(text) {
  const source = String(text ?? '');
  return countPasteLines(source) > PASTE_COLLAPSE_LINE_THRESHOLD || source.length > PASTE_COLLAPSE_CHAR_THRESHOLD;
}

export function renderCollapsedPaste(text) {
  return `[Pasted ${countPasteLines(text)} lines — Enter to run, Backspace to clear]`;
}

export function installPasteCollapse(rl, options = {}) {
  if (!rl || rl.terminal === false || typeof rl._ttyWrite !== 'function') return () => {};
  const original = rl._ttyWrite.bind(rl);
  let collapsed = null;
  let collecting = '';
  let inPaste = false;

  function refresh(line) {
    rl.line = line;
    rl.cursor = line.length;
    if (typeof rl._refreshLine === 'function') rl._refreshLine();
  }

  function showCollapsed(text) {
    collapsed = text;
    refresh(renderCollapsedPaste(text));
  }

  function consumePaste(body) {
    inPaste = false;
    collecting = '';
    if (shouldCollapsePaste(body)) {
      showCollapsed(body);
      return true;
    }
    original(body);
    return true;
  }

  rl._ttyWrite = (s, key) => {
    const str = s == null ? '' : String(s);

    if (str.includes(BRACKETED_PASTE_START) || key?.name === 'paste-start') {
      inPaste = true;
      collecting = str.replace(BRACKETED_PASTE_START, '');
      if (collecting.includes(BRACKETED_PASTE_END) || key?.name === 'paste-end') {
        return consumePaste(collecting.replace(BRACKETED_PASTE_END, ''));
      }
      return undefined;
    }
    if (inPaste) {
      collecting += str;
      if (collecting.includes(BRACKETED_PASTE_END) || key?.name === 'paste-end') {
        return consumePaste(collecting.replace(BRACKETED_PASTE_END, ''));
      }
      return undefined;
    }

    if (collapsed) {
      if (key?.name === 'backspace' || key?.name === 'delete') {
        collapsed = null;
        refresh('');
        return undefined;
      }
      if (key?.name === 'return' || key?.name === 'enter') {
        const text = collapsed;
        collapsed = null;
        rl.line = text;
        rl.cursor = text.length;
        return original('\n', { name: 'return' });
      }
    }

    if (str && !key?.name && shouldCollapsePaste(str.replace(/\n$/, ''))) {
      const payload = str.endsWith('\n') ? str.slice(0, -1) : str;
      showCollapsed(payload);
      return undefined;
    }

    return original(s, key);
  };

  try { options.output?.write?.(BRACKETED_PASTE_ENABLE); } catch { /* ignore */ }
  return () => {
    rl._ttyWrite = original;
    try { options.output?.write?.(BRACKETED_PASTE_DISABLE); } catch { /* ignore */ }
  };
}

function resolveShellIdentity(state) {
  if (state.identity && state.identityCwd === state.cwd) return state.identity;
  try { state.identity = detectCliProject(state.cwd); }
  catch { state.identity = { project: path.basename(state.cwd || ''), branch: '', root: state.cwd }; }
  state.identityCwd = state.cwd;
  return state.identity;
}

function renderShellSessionFooter(state) {
  const identity = resolveShellIdentity(state);
  const preferences = readCliPreferences(state.cwd) || {};
  return renderCliFooter({
    projectName: identity.project,
    branch: identity.branch,
    cwd: compactCwd(state.cwd),
    model: state.hookEffectiveConfig?.model_key || state.session?.provider_model_id || state.session?.model_key || preferences.modelPreference,
    provider: state.providerState?.provider || state.session?.provider_state?.provider,
    effort: state.hookEffectiveConfig?.reasoning_effort || state.session?.reasoning_effort || preferences.reasoningEffort,
    tier: state.hookEffectiveConfig?.requested_service_tier || state.session?.actual_service_tier || state.session?.requested_service_tier || preferences.serviceTier,
    usageSnapshot: state.usageSnapshot || state.session?.usage_snapshot,
    elapsedMs: state.lastTurnElapsedMs ?? (state.session ? localSessionElapsedMs(state.session) : undefined),
    action: state.activity?.active ? 'working' : '',
  });
}

export function tokenizeShellLine(input = '') {
  const source = String(input);
  const tokens = [];
  let token = '';
  let quote = '';
  let started = false;
  const flush = () => {
    if (!started) return;
    tokens.push(token);
    token = '';
    started = false;
  };
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = '';
      else token += ch;
      started = true;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (/\s/.test(ch)) { flush(); continue; }
    token += ch;
    started = true;
  }
  flush();
  return tokens;
}

export function renderShellCatalog() {
  const next = SHELL_PHASES.find((phase) => phase.status === 'next' || phase.status === 'current');
  return [
    '',
    '  ' + identityLine({}),
    '  Type normally to work with the selected model.',
    '',
    '    /        command picker',
    '    /model   model · reasoning · processing',
    '    /usage   tokens · cost · resume receipt',
    '    /help    focused help',
    '    /exit    return to host shell',
    '',
    `  ${next?.label ?? 'interactive runtime'} · ${SLASH_COMMANDS.length} commands available through /`,
    '',
  ].join('\n');
}

function parseDeployOptions(args, cwd) {
  const opts = { cwd, target: '', accountId: '' };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--target') opts.target = args[++i] || '';
    else if (arg === '--account-id') opts.accountId = args[++i] || '';
    else throw usageError(`unknown /deploy option: ${arg}`, { command: 'agentsam shell' });
  }
  return opts;
}

function spawnGit(cwd, args) {
  const result = spawnSync('git', args, { cwd, stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw processError(`git exited ${result.status}`, { command: 'agentsam shell', nativeExitCode: result.status });
}

export function selectedModel(cwd, state = null, options = {}) {
  const saved = readCliPreferences(cwd) || {};
  const sessionConfig = {
    ...(state?.hookEffectiveConfig || {}),
    // An explicit exec model is a new routing decision. Do not leak another
    // model's persisted reasoning effort or service tier into that call.
    ...(state?.execModelKey ? {
      model_key: state.execModelKey,
      reasoning_effort: state.execReasoningEffort || 'auto',
      requested_service_tier: state.execServiceTier || 'default',
    } : {
      ...(state?.execReasoningEffort ? { reasoning_effort: state.execReasoningEffort } : {}),
      ...(state?.execServiceTier ? { requested_service_tier: state.execServiceTier } : {}),
    }),
  };
  const preferences = {
    ...saved,
    modelPreference: saved.modelPreference || 'auto',
    reasoningEffort: saved.reasoningEffort || 'auto',
    serviceTier: saved.serviceTier || 'default',
    ...(sessionConfig.model_key ? { modelPreference: sessionConfig.model_key } : {}),
    ...(sessionConfig.reasoning_effort ? { reasoningEffort: sessionConfig.reasoning_effort } : {}),
    ...(sessionConfig.requested_service_tier ? { serviceTier: sessionConfig.requested_service_tier } : {}),
  };
  const snapshot = saved.modelSnapshot?.model_key === preferences.modelPreference
    ? mergeModelReference(saved.modelSnapshot)
    : null;
  let model = snapshot || getModelRecord(preferences.modelPreference);
  if (!model && sessionConfig.model_key && sessionConfig.model_key.includes(':')) {
    const [provider, ...modelParts] = sessionConfig.model_key.split(':');
    const providerModelId = modelParts.join(':');
    if (provider && providerModelId) {
      model = {
        model_key: sessionConfig.model_key,
        provider,
        provider_model_id: providerModelId,
        label: providerModelId,
        context_window: null,
        context_window_source: 'unknown',
        max_output_tokens: null,
        max_output_tokens_source: 'unknown',
        reasoning_efforts: ['auto'],
        default_reasoning_effort: null,
        service_tiers: ['default'],
        capabilities: {},
      };
    }
  }
  const automatic = preferences.modelPreference === 'auto' || !preferences.modelPreference;
  if (!model && automatic) {
    // Automatic may restore a verified snapshot. If none exists, the first turn
    // resolves one from this user's live provider inventory rather than failing.
    const last = mergeModelReference(saved.modelSnapshot);
    model = last?.availability === 'available' ? last : null;
  }
  if (!model && automatic && options.allowAutoUnresolved === true) return { preferences, model: null };
  if (!model) {
    throw processError('No verified chat model selected. Use /model to choose from your connected providers; local embeddings are not a chat-model fallback.', { command: 'agentsam shell' });
  }
  const overridden = Boolean(sessionConfig.model_key && saved.modelPreference
    && saved.modelPreference !== 'auto' && sessionConfig.model_key !== saved.modelPreference);
  return { preferences, model, override: overridden
    ? { source: 'session policy (hookEffectiveConfig)', model_key: sessionConfig.model_key, saved_model_key: saved.modelPreference }
    : null };
}

export async function resolveAutomaticModel(cwd, state = {}, excludedModelKeys = []) {
  const status = state.modelInventory || await collectModelsStatus({
    home: state.home,
    env: state.env || process.env,
    includeAccount: true,
    providerFetchImpl: state.providerFetchImpl || fetch,
    fetchImpl: state.providerFetchImpl || fetch,
    ...(state.accountFetchImpl ? { accountFetchImpl: state.accountFetchImpl } : {}),
  });
  const excluded = new Set(excludedModelKeys);
  const eligible = (row) => row.model && !excluded.has(row.model.model_key);
  const scopedStatus = state.acpRunId || state.execCredentialSource === 'account_vault'
    ? { ...status, availableModels: [], local: null }
    : state.execCredentialSource === 'machine' ? { ...status, accountInventory: null } : status;
  const candidates = [...modelOptions(scopedStatus), ...modelOptions(scopedStatus, { all: true })].filter(eligible);
  const seen = new Set();
  let option;
  for (const candidate of candidates) {
    if (seen.has(candidate.value)) continue;
    seen.add(candidate.value);
    if (state.spendControl && state.spendPolicy && hasSpendLimit(state.spendPolicy) && candidate.model.provider !== 'ollama') {
      const priced = await state.spendControl.priced(candidate.model);
      if (!resolveProviderPricing(priced) || !Number.isSafeInteger(priced.context_window) || priced.context_window <= 0) continue;
    }
    option = candidate;
    break;
  }
  if (!option?.model) {
    throw createToolError({
      tool: 'models',
      domain: 'model',
      reason: 'model_unavailable',
      stage: 'resolve',
      message: state.spendPolicy && hasSpendLimit(state.spendPolicy)
        ? 'No verified chat model with a provable cost bound is available under the current spend policy. Choose a priced model or configure another provider.'
        : 'No verified chat-capable model is available for the configured credentials.',
      remediation: { message: 'Add a provider with agentsam providers add <provider>, then retry.' },
    });
  }
  const model = option.model;
  updateCliPreferences(cwd, { modelSnapshot: model });
  return model;
}

export async function resolveModelForTurn(cwd, state) {
  const selected = selectedModel(cwd, state, { allowAutoUnresolved: true });
  const { preferences } = selected;
  const automatic = preferences.modelPreference === 'auto' || !preferences.modelPreference;
  let model = selected.model;
  if (automatic && model && state.spendControl && state.spendPolicy && hasSpendLimit(state.spendPolicy) && model.provider !== 'ollama') {
    const priced = await state.spendControl.priced(model);
    if (!resolveProviderPricing(priced) || !Number.isSafeInteger(priced.context_window) || priced.context_window <= 0) {
      model = await resolveAutomaticModel(cwd, state, [model.model_key]);
    }
  }
  if (!model && automatic) model = await resolveAutomaticModel(cwd, state);

  if (model.provider === 'ollama') {
    const config = resolveOllamaConfig({}, state.env || process.env);
    const probe = await probeOllamaModel(model.provider_model_id, config, state.providerFetchImpl || fetch);
    if (!probe.ok) throw processError('ollama_model_probe_failed:' + model.provider_model_id + ':' + (probe.error || 'unknown'), { command: 'agentsam shell' });
    model = {
      ...model,
      context_window: probe.context_window,
      context_window_source: probe.context_window_source || 'unknown',
      capabilities: { ...(model.capabilities || {}), local_runtime: true, ...(Object.fromEntries((probe.capabilities || []).map((name) => [name, true]))) },
    };
    updateCliPreferences(cwd, automatic ? { modelSnapshot: model } : { modelPreference: model.model_key, modelSnapshot: model });
    return {
      preferences: { ...(readCliPreferences(cwd) || preferences), reasoningEffort: preferences.reasoningEffort, serviceTier: preferences.serviceTier },
      model,
      credential: null,
      verification: 'local_runtime',
    };
  }

  const accountCredentialResolver = state.resolveAccountProviderCredential || getAccountProviderCredential;
  // A credential-scoped inventory choice must retain its authority during execution.
  // Hosted ACP always uses the account boundary; an explicitly local CLI choice
  // may use its own machine key, but never skips account spend admission.
  const requestedPlane = state.execCredentialSource || model.credential_plane;
  if (state.acpRunId && state.execCredentialSource === 'machine') throw usageError('Hosted ACP cannot use machine-local provider credentials.', { command: 'agentsam exec' });
  const plane = state.acpRunId ? 'account_vault' : requestedPlane;
  // Explicit model references can originate from the SDK's static catalog,
  // which contains no account credential identity. Bind vault execution to
  // the same verified inventory selection the account's model picker uses.
  // A saved account-vault binding is never silently replaced.
  if (plane === 'account_vault' && (!model.credential_id || model.credential_plane === 'machine')) {
    const inventory = state.modelInventory?.accountInventory || await (state.getAccountModelInventory || getAccountModelInventory)({
      home: state.home, env: state.env || process.env,
      fetchImpl: state.accountFetchImpl || fetch,
    }).then(result => result.ok ? { ok: true, ...result.inventory } : result);
    if (!inventory?.ok) throw new Error('account_model_inventory_unavailable:' + (inventory?.error || 'unknown'));
    const candidates = (inventory.availableModels || []).filter(row =>
      row.model_key === model.model_key && row.provider === model.provider && row.availability === 'available' && row.credential_id);
    const bindings = new Set(candidates.map(row => row.credential_id));
    if (bindings.size !== 1) throw new Error((bindings.size ? 'provider_connection_required:' : 'account_model_credential_unavailable:') + model.provider);
    model = mergeModelReference({ ...model, ...candidates[0], credential_plane: 'account_vault' });
  }
  const accountCredential = plane === 'machine' ? null : await accountCredentialResolver(model.provider, {
    home: state.home,
    env: state.env || process.env,
    credentialId: model.credential_id || model.credentialId || null,
    fetchImpl: state.accountCredentialFetchImpl || state.providerFetchImpl,
    timeoutMs: state.accountCredentialTimeoutMs || 12_000,
  });
  if (accountCredential?.error && !['provider_credential_not_found', 'account_authority_unavailable'].includes(accountCredential.error)) {
    // Only an actual absence of an account key (or no account authority in a
    // standalone local run) permits machine-profile fallback. Authorization,
    // ambiguity, identity-store and transport failures must remain visible.
    throw new Error(accountCredential.error + ':' + model.provider);
  }
  if (plane === 'account_vault' && (!accountCredential?.ok || !accountCredential.credential?.value)) throw new Error('account_provider_credential_unavailable:' + model.provider + ':' + (accountCredential?.error || 'not_configured'));
  if (plane === 'account_vault' && model.credential_id && accountCredential.credential.credential_id !== model.credential_id) {
    throw new Error('model_credential_binding_mismatch:' + model.provider);
  }
  const machineCredential = resolveProviderCredential(model.provider, { home: state.home, env: state.env || process.env });
  const credential = accountCredential?.ok && accountCredential.credential?.value
    ? accountCredential.credential
    : {
        ...machineCredential,
        account_id: machineCredential.account_id || accountCredential?.account_id || null,
      };
  if (!credential.configured || !credential.value) {
    throw new Error('provider_credential_unavailable:' + model.provider + ':' + (credential.error || credential.env || accountCredential?.error || 'not_configured'));
  }

  const discovery = await discoverProviderModels(model.provider, credential, { fetchImpl: state.providerFetchImpl || fetch });
  if (discovery.ok) {
    const live = discovery.models.find((row) => row.provider_model_id === model.provider_model_id || row.model_key === model.model_key);
    if (!live) {
      throw processError('selected_model_not_available_for_credential:' + model.provider + ':' + model.provider_model_id, { command: 'agentsam shell' });
    }
    model = { ...live, credential_plane: accountCredential?.ok ? 'account_vault' : 'machine', credential_id: credential.credential_id || null };
    updateCliPreferences(cwd, automatic ? { modelSnapshot: model } : { modelPreference: model.model_key, modelSnapshot: model });
    return {
      preferences: { ...(readCliPreferences(cwd) || preferences), reasoningEffort: preferences.reasoningEffort, serviceTier: preferences.serviceTier },
      model,
      credential,
      verification: 'provider_api',
    };
  }

  if (preferences.modelSnapshot?.availability === 'available') {
    return { preferences, model, credential, verification: 'cached_provider_snapshot', discoveryError: modelDiscoveryIssue(discovery.error) || null };
  }
  throw processError('provider_model_discovery_failed:' + model.provider + ':' + (modelDiscoveryIssue(discovery.error) || 'unknown'), { command: 'agentsam shell' });
}

/** One write path for model/reasoning/tier: prefs are already persisted by the
 * selector; this syncs the authorized session config + active session + UI
 * state so the next dispatched request uses exactly what was selected.
 * A provider/model change invalidates provider continuation + inventory. */
export function applyModelSelection(state, preferences = {}) {
  const modelKey = preferences.modelPreference && preferences.modelPreference !== 'auto'
    ? preferences.modelPreference : null;
  const previousModelKey = state.hookEffectiveConfig?.model_key || state.session?.model_key || null;
  state.hookEffectiveConfig = {
    ...(state.hookEffectiveConfig || {}),
    model_key: modelKey,
    reasoning_effort: preferences.reasoningEffort && preferences.reasoningEffort !== 'auto' ? preferences.reasoningEffort : null,
    requested_service_tier: preferences.serviceTier || 'default',
  };
  if (previousModelKey !== modelKey) {
    state.providerState = null;
    state.modelInventory = null; // provider change refreshes inventory; no silent fallback
  }
  if (state.session) {
    persistSession(state, {
      model_key: modelKey,
      reasoning_effort: state.hookEffectiveConfig.reasoning_effort,
      requested_service_tier: state.hookEffectiveConfig.requested_service_tier,
    });
  }
  return state.hookEffectiveConfig;
}

/** Selector owns input while open: suspend prompt chrome, resume exactly once. */
export async function withSelectorInput(state, fn) {
  state.rl?.pause?.();
  state.promptBox?.suspend?.();
  try { return await fn(); }
  finally {
    state.promptBox?.resume?.();
    if (process.stdin.isPaused()) process.stdin.resume();
    state.rl?.resume?.();
  }
}

async function chooseReasoning(cwd, args, state) {
  const { preferences, model } = selectedModel(cwd, state);
  const choices = reasoningOptions(model.model_key, model);
  const supported = choices.map(row => row.value);
  let effort = String(args[0] || '').trim().toLowerCase();
  if (!effort) {
    if (supported.length === 1) { writeLine(state.write, '  This model does not expose adjustable reasoning. Provider default is used.'); return; }
    if (!state.interactive) {
      writeLine(state.write, '  ' + model.provider_model_id + ' reasoning: ' + supported.join(' | '));
      writeLine(state.write, '  provider default: ' + (model.default_reasoning_effort || 'unknown'));
      writeLine(state.write, '  current: ' + (preferences.reasoningEffort || 'auto'));
      return;
    }
    const choice = await select({
      message: 'Reasoning level · ' + model.provider_model_id,
      initialValue: supported.includes(preferences.reasoningEffort) ? preferences.reasoningEffort : 'auto',
      maxItems: MENU_ROWS, options: choices,
    });
    if (isCancel(choice)) return;
    effort = choice;
  }
  if (!supported.includes(effort)) throw usageError('unsupported reasoning level for ' + model.provider_model_id + ': ' + effort, { command: 'agentsam shell' });
  const saved = updateCliPreferences(cwd, { reasoningEffort: effort });
  applyModelSelection(state, saved);
  writeLine(state.write, '  reasoning → ' + effort);
}

function setServiceTier(cwd, tier, write, state = {}) {
  const { model } = selectedModel(cwd, state);
  if (!model.service_tiers.includes(tier)) throw usageError(`${model.provider_model_id} does not declare ${tier} processing support`, { command: 'agentsam shell' });
  const saved = updateCliPreferences(cwd, { serviceTier: tier });
  if (state && (state.session || state.hookEffectiveConfig)) applyModelSelection(state, saved);
  const label = tier === 'default' ? 'standard' : tier;
  writeLine(write, `  processing → ${label}`);
  if (tier === 'fast') writeLine(write, '  Fast is a paid latency choice; Agent Sam will account for its model-specific pricing multiplier.');
  if (tier === 'flex') writeLine(write, '  Flex trades latency/capacity availability for lower cost; it is not Batch.');
}

async function showCommandPicker(state) {
  if (!state.interactive) {
    state.write(renderShellCatalog());
    return;
  }
  const groups = groupSlashCommands(SLASH_COMMANDS);
  const group = await select({ message: 'Command group', maxItems: 8,
    options: groups.map((item) => ({ value: item.lane, label: item.label, hint: item.commands.length + ' commands' })),
  });
  if (isCancel(group)) return;
  const choice = await select({ message: groups.find((item) => item.lane === group).label, maxItems: 8,
    options: groups.find((item) => item.lane === group).commands.map((row) => ({ value: row.cmd, label: row.cmd, hint: row.description })),
  });
  if (isCancel(choice)) return;
  await dispatchShellLine(choice, state);
}

// Explicit development HTTP adapter retained for callers that provide a destination.
// Interactive agent turns never use this endpoint.
export async function runLocalAgent(goal, write, options = {}) {
  if (!goal) {
    writeLine(write, '  Development adapter requires an explicit goal and server URL.');
    return;
  }
  const base = String(options.baseUrl || process.env.AGENTSAM_LOCAL_URL || '').replace(/\/$/, '');
  if (!base) throw usageError('Development adapter requires an explicit server URL. Use agentsam agent run for normal execution.', { command: 'agentsam shell' });
  const fetchImpl = options.fetchImpl || fetch;
  const activity = options.activity || createInlineActivity({ write, label: 'Thinking', interactive: options.interactive });
  let response;
  activity.start('thinking');
  try {
    response = await fetchImpl(`${base}/api/agentsam/message`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: goal }),
    });
  } catch (error) {
    activity.fail('unavailable');
    throw processError(`local Agent Sam unavailable at ${base} — run \`npm run dev\` first (${error?.message || error})`, { command: 'agentsam shell', cause: error });
  }
  let text;
  try { text = await response.text(); }
  catch (error) { activity.fail('response error'); throw processError(`local Agent Sam response could not be read: ${error?.message || error}`, { command: 'agentsam shell', cause: error }); }
  if (!response.ok) { activity.fail(`HTTP ${response.status}`); throw processError(`local Agent Sam returned HTTP ${response.status}: ${text.slice(0, 400)}`, { command: 'agentsam shell' }); }
  activity.succeed('done');
  try { writeLine(write, JSON.stringify(JSON.parse(text), null, 2)); }
  catch { writeLine(write, text); }
}

async function showLocalLogs(cwd, write) {
  const dbPath = runtimeDatabasePath(cwd);
  if (!fs.existsSync(dbPath)) { writeLine(write, '  No local Agent Sam runs yet.'); return; }
  const { createLocalSqliteDatabase } = await import('../local/sqlite.js');
  const db = await createLocalSqliteDatabase(dbPath);
  try {
    const runs = await db.prepare('SELECT id, model_key, status, started_at_unix FROM agentsam_agent_run ORDER BY started_at_unix DESC LIMIT 20').all();
    if (!runs.results.length) { writeLine(write, '  No local Agent Sam runs yet.'); return; }
    writeLine(write, '\n  Recent Agent Sam runs');
    for (const row of runs.results) writeLine(write, `  ${new Date(Number(row.started_at_unix) * 1000).toISOString()} ${String(row.status || '').padEnd(10)} ${row.model_key || 'model unknown'} · ${row.id}`);
    writeLine(write, '');
  } finally { db.close(); }
}

function formatCount(value) {
  return Math.max(0, Number(value || 0)).toLocaleString('en-US');
}

function formatUsd(value) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount)) return 'unavailable';
  const currency = String.fromCharCode(36);
  if (amount === 0) return currency + '0.000000';
  return currency + (amount < 0.01 ? amount.toFixed(6) : amount.toFixed(4));
}

function formatElapsed(ms) {
  const totalSeconds = Math.max(0, Math.round(Number(ms || 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export function renderSessionReceipt(session) {
  if (!session) return '';
  const usage = session.cumulative_usage || {};
  const input = Number(usage.input_tokens || 0);
  const output = Number(usage.output_tokens || 0);
  const cached = Number(usage.cached_input_tokens || 0);
  const cacheWrite = Number(usage.cache_write_tokens || 0);
  const reasoning = Number(usage.reasoning_tokens || 0);
  const total = input + output;
  const active = Number(session.usage_snapshot?.current_context?.input_tokens || 0);
  const model = session.provider_model_id || session.model_key || 'model unavailable';
  const breakdown = session.cost_breakdown_usd || {};
  const componentTotal = ['input', 'cached_input', 'cache_write', 'output'].reduce((sum, key) => sum + Number(breakdown[key] || 0), 0);
  const elapsed = localSessionElapsedMs(session);
  const lines = [
    '',
    'Session summary',
    `Token usage: total=${formatCount(total)} input=${formatCount(input)}${cached ? ` (+ ${formatCount(cached)} cached)` : ''}${cacheWrite ? ` (+ ${formatCount(cacheWrite)} cache write)` : ''} output=${formatCount(output)}${reasoning ? ` reasoning=${formatCount(reasoning)}` : ''}`,
    `Spent: ${formatUsd(session.total_cost_usd)} · ${model}${session.actual_service_tier ? ` · ${session.actual_service_tier}` : ''}`,
    `Elapsed: ${formatElapsed(elapsed)}`,
  ];
  if (componentTotal > 0) {
    lines.push(`Cost breakdown: input ${formatUsd(breakdown.input)} · cached ${formatUsd(breakdown.cached_input)} · cache write ${formatUsd(breakdown.cache_write)} · output ${formatUsd(breakdown.output)}`);
  }
  if (session.latest_compaction) lines.push(`Latest compaction: ${session.latest_compaction.compaction_id || 'completed'} · ${formatUsd(session.latest_compaction.cost_usd)}`);
  if (active) lines.push(`Active context: ${formatCount(active)} tokens`);
  lines.push('', 'To continue this session, run:', `  agentsam resume ${session.id}`, '', 'Or run:', '  agentsam resume', '', 'and select:', `  ${session.title || 'this session'}`, '');
  return lines.join('\n');
}

function persistSession(state, patch = {}) {
  if (!state.session) return null;
  state.session = saveLocalSession({ ...state.session, ...patch }, { home: state.home, projectRoot: state.projectRoot });
  return state.session;
}

async function syncShellSessions(state) {
  const accountId=readAccountSession({home:state.home})?.account_id;
  if (!accountId) return;
  state.session=await recordLocalSessionTerminal(state.session,{home:state.home,projectRoot:state.projectRoot});
  const results=await flushLocalSessionOutbox({home:state.home,projectRoot:state.projectRoot,accountId});
  for (const result of results) if (result.session?.id===state.session?.id) state.session=result.session;
}

function recordSessionInput(state, input) {
  const value = String(input || '').trim();
  if (!state.session || !value) return;
  const housekeeping = new Set(['/exit', '/quit', '/session', '/help', '/', '/menu', '/clear']);
  if (housekeeping.has(value.toLowerCase())) return;
  persistSession(state, {
    status: 'active',
  });
}

function safeToolInput(value, depth = 0) {
  if (depth > 3) return '[nested]';
  if (Array.isArray(value)) return value.slice(0, 12).map((row) => safeToolInput(row, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (/token|secret|password|api[_-]?key|authorization/i.test(key)) output[key] = '[REDACTED]';
    else output[key] = safeToolInput(item, depth + 1);
  }
  return output;
}

async function approveModelRequest(preflight, state) {
  const projected = Number(preflight.projected_max_call_cost_usd);
  const threshold = Number(process.env.AGENTSAM_CONFIRM_CALL_COST_USD || 0);
  if (!(Number.isFinite(projected) && projected >= 0)) return true;
  if (!(Number.isFinite(threshold) && threshold > 0) || projected <= threshold) return true;

  const approvedCeiling = Number(state.session?.approved_projected_call_cost_usd || 0);
  if (approvedCeiling > 0 && projected <= approvedCeiling) return true;
  if (!state.interactive) return false;

  state.activity?.clear?.();
  writeLine(state.write, '');
  writeLine(state.write, '  ◆ Model cost approval');
  writeLine(state.write, `    model       ${preflight.model}`);
  writeLine(state.write, `    reasoning   ${preflight.reasoning_effort}`);
  writeLine(state.write, `    processing  ${preflight.service_tier}`);
  writeLine(state.write, `    context     ~${formatCount(preflight.estimated_input_tokens)} input tokens`);
  writeLine(state.write, `    max call    ${formatUsd(projected)} conservative ceiling`);
  if (Number.isFinite(preflight.tokens_until_pricing_threshold)) writeLine(state.write, `    headroom    ${formatCount(preflight.tokens_until_pricing_threshold)} tokens`);
  const approved = await confirm({ message: 'Allow this call?', initialValue: false });
  if (isCancel(approved) || approved !== true) return false;
  persistSession(state, { approved_projected_call_cost_usd: Math.max(approvedCeiling, projected) });
  state.activity?.start?.('Working');
  return true;
}

async function approveToolExecution(request, state) {
  const { status, sideEffects, key } = executionApprovalRoute(request, state);
  if (status === 'denied') throw createToolError({
    tool: request?.capability_id || 'tool',
    reason: 'tool_permission_denied',
    stage: 'authorize',
    message: 'Tool execution denied: missing or unrecognized side-effect declaration.',
  });
  if (status === 'approved') return true;
  if (status === 'pending') {
    const pending = createToolError({
      tool: request.capability_id,
      reason: 'tool_approval_required',
      stage: 'authorize',
      message: `Approval required before executing ${request.capability_id}`,
    });
    pending.approval = { status: 'pending', capability_id: request.capability_id,
      target: compactCwd(state.cwd), side_effects: sideEffects,
      input: safeToolInput(request.input || {}), approval_key: key };
    throw pending;
  }
  const summary = JSON.stringify(safeToolInput(request.input || {}));
  state.activity?.clear?.();
  writeLine(state.write, '');
  writeLine(state.write, '  Agent Sam needs execution permission');
  writeLine(state.write, `  action  ${key}`);
  writeLine(state.write, `  target  local runtime · ${compactCwd(state.cwd)}`);
  writeLine(state.write, `  effect  ${sideEffects}`);
  if (summary && summary !== '{}') writeLine(state.write, `  input   ${summary.length > 500 ? `${summary.slice(0, 497)}...` : summary}`);
  writeLine(state.write, '  secrets remain runtime-owned and are not included in the model-visible result.');

  const choice = await select({
    message: `Allow ${key}?`,
    options: consentOptions({ alwaysLabel: `Always allow ${key} in this project` }),
  });
  if (isCancel(choice) || choice === 'deny') return false;
  if (choice === 'always') grantExecutionApproval({ cwd: state.cwd, key, label: key }, { home: state.home });
  state.activity?.start?.(`Working · ${request.capability_id}`);
  return true;
}

async function runInteractiveCompaction(args, state) {
  if (args.length > 1 || (args.length && args[0] !== 'status')) throw usageError('Usage: /compact [status]', { command: 'agentsam shell' });
  const { model } = selectedModel(state.cwd, state);
  const supported = ['openai', 'grok'].includes(model.provider) && model.capabilities?.compaction === true;
  const report = buildContextEconomicsReport(state.cwd, { activeInputTokens: state.usageSnapshot?.current_context?.input_tokens ?? state.session?.usage_snapshot?.current_context?.input_tokens });
  if (args[0] === 'status') {
    writeLine(state.write, `  Compaction · ${model.provider}/${model.provider_model_id}`);
    writeLine(state.write, `  support       ${supported ? 'native' : 'unavailable'}`);
    writeLine(state.write, `  active        ${report.active_input_tokens ?? 'unknown'} tokens`);
    writeLine(state.write, `  threshold     ${report.compact_at_tokens ?? 'unknown'} tokens`);
    writeLine(state.write, `  automatic     ${supported && state.session?.auto_compact !== false ? 'enabled' : 'disabled'}`);
    const receipt = state.session?.latest_compaction;
    writeLine(state.write, `  latest        ${receipt ? `${receipt.compaction_id} · ${receipt.created_at} · ${formatUsd(receipt.cost_usd)}` : 'none'}`);
    return;
  }
  if (!supported) throw processError(`native_compaction_unavailable:${model.provider}`, { command: 'agentsam shell' });
  if (!state.session || state.session.model_key !== model.model_key) throw processError('compaction_active_model_session_required', { command: 'agentsam shell' });
  const previous = state.providerState || loadSessionContinuation(state.session);
  if (!previous?.previous_response_id && !previous?.compacted_input?.length && !previous?.compaction_input?.length) throw processError('compaction_context_unavailable', { command: 'agentsam shell' });
  const credential = resolveProviderCredential(model.provider, { home: state.home });
  const provider = createProviderAdapter({ modelRecord: model, credential, fetchImpl: state.providerFetchImpl, spendControl: await createCliSpendController(state) });
  if (typeof provider.compact !== 'function') throw processError(`native_compaction_unavailable:${model.provider}`, { command: 'agentsam shell' });
  const result = await provider.compact({
    model: model.provider_model_id, modelRecord: model, providerState: previous,
    promptCacheKey: state.session.id,
    tokensBefore: report.active_input_tokens, cumulativeUsage: state.session.cumulative_usage,
  });
  if (!Array.isArray(result.output) || !result.output.length) throw processError('provider_compaction_output_missing', { command: 'agentsam shell' });
  const receipt = checkpointCompaction(state, model, result);
  writeLine(state.write, `  Compacted · ${receipt.compaction_id} · ${formatUsd(receipt.cost_usd)} · continuation saved`);
}

function checkpointCompaction(state, model, result) {
  const delta = result.usage_delta || result.usage || {};
  const cumulative = Object.fromEntries(['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_tokens', 'reasoning_tokens'].map(key => [key, Number(state.session.cumulative_usage?.[key] || 0) + Number(delta[key] || 0)]));
  const providerState = { provider: model.provider, ...(result.provider_state || {}), previous_response_id: null, compacted_input: result.output };
  const usageSnapshot = { current_context: { input_tokens: Math.ceil(JSON.stringify(result.output).length / 4), window_tokens: model.context_window }, cumulative, estimate_kind: 'local' };
  const receipt = { compaction_id: result.compaction_id, provider: model.provider, model: model.provider_model_id, created_at: new Date().toISOString(), usage: delta, cost_usd: result.cost?.total_usd || 0 };
  persistSession(state, {
    provider_state: providerState, usage_snapshot: usageSnapshot, cumulative_usage: cumulative,
    latest_compaction: receipt,
    total_cost_usd: Number(state.session.total_cost_usd || 0) + Number(result.cost?.total_usd || 0),
    cost_breakdown_usd: Object.fromEntries(['input', 'cached_input', 'cache_write', 'output'].map(key => [key, Number(state.session.cost_breakdown_usd?.[key] || 0) + Number(result.cost?.components_usd?.[key] || 0)])),
  });
  state.providerState = providerState;
  state.usageSnapshot = usageSnapshot;
  return receipt;
}

async function ensureShellHookExperience(state) {
  if (state.hookExperience) return state.hookExperience;
  const experience = await createProjectHookRuntime({
    cwd: state.cwd,
    projectRoot: state.projectRoot,
    home: state.home,
    sessionId: state.session?.id,
    conversationId: state.session?.conversation_id,
    hooks: state.codeHooks,
    publishLifecycle: true,
  });
  state.hookExperience = experience;
  if (!state.hookSessionStarted) {
    const config = {
      model_key: state.session?.model_key || null,
      reasoning_effort: state.session?.reasoning_effort || null,
      requested_service_tier: state.session?.requested_service_tier || 'default',
      auto_compact: state.session?.auto_compact !== false,
    };
    const started = await experience.runtime.dispatch('session_start', {
      config,
      project_root: state.projectRoot,
      cwd: state.cwd,
    }, {
      session_id: state.session?.id,
      source: 'agentsam-cli',
    }, { cwd: state.cwd });
    const modified = started.input.config || config;
    const allowed = {};
    for (const key of ['model_key', 'reasoning_effort', 'requested_service_tier', 'auto_compact']) {
      if (modified[key] !== undefined) allowed[key] = modified[key];
    }
    state.hookEffectiveConfig = { ...config, ...allowed };
    if (state.session && Object.keys(allowed).length) persistSession(state, allowed);
    state.hookSessionContext = started.output.additional_context || null;
    state.hookSessionStarted = true;
  }
  return experience;
}

async function runInteractiveModelTurn(prompt, state) {
  const hookExperience = await ensureShellHookExperience(state);
  const spendControl = await createCliSpendController(state);
  if ((state.requireSpendControl || state.acpRunId) && !spendControl) throw new Error('spend_control_required');
  const spendPolicy = spendControl ? await spendControl.policy() : null;
  const modelState = { ...state, spendControl, spendPolicy };
  const resolved = await resolveModelForTurn(state.cwd, modelState);
  const { preferences, model, credential } = resolved;
  const provider = createProviderAdapter({
    spendControl,
    modelRecord: model,
    credential,
    endpoint: model.provider === 'ollama' ? (process.env.AGENTSAM_OLLAMA_ENDPOINT || process.env.OLLAMA_BASE_URL || process.env.OLLAMA_HOST) : undefined,
    fetchImpl: state.providerFetchImpl,
  });
  const mediaUsage = {
    calls: 0,
    input_tokens: 0, output_tokens: 0, cached_input_tokens: 0,
    cache_write_tokens: 0, reasoning_tokens: 0,
    totalCostUsd: 0,
    costBreakdown: { input: 0, cached_input: 0, cache_write: 0, output: 0 },
  };
  let mediaRunId = state.session?.id || undefined;
  let mediaModelEventHandler = () => {};
  const modelIdentity = { provider: model.provider, model: model.provider_model_id };
  const recordMediaModelUsage = result => {
    const delta = result?.usage_delta || {};
    for (const key of ['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_tokens', 'reasoning_tokens']) {
      mediaUsage[key] += Math.max(0, Number(delta[key]) || 0);
    }
    const cost = result?.cost;
    if (cost && Number.isFinite(Number(cost.total_usd))) {
      mediaUsage.totalCostUsd += Number(cost.total_usd);
      for (const key of ['input', 'cached_input', 'cache_write', 'output']) {
        mediaUsage.costBreakdown[key] += Math.max(0, Number(cost.components_usd?.[key]) || 0);
      }
    }
    mediaUsage.calls += 1;
  };
  const runMediaModel = async ({ input, maxOutputTokens = 1800, timeoutMs = 60000 }) => {
    const result = await provider.create({
      model: model.provider_model_id,
      modelRecord: model,
      input,
      tools: [],
      maxOutputTokens,
      timeoutMs,
      store: false,
      emit: mediaModelEventHandler,
      runId: mediaRunId,
    });
    recordMediaModelUsage(result);
    return {
      provider: model.provider,
      model: model.provider_model_id,
      text: String(result?.output_text || '').trim(),
      usage: result?.usage_delta || null,
      cost: result?.cost || null,
    };
  };
  const visionAnalyze = supportsImageInput(model) ? async ({ prompt, images }) => {
    const attachments = (images || []).map(image => ({
      mimeType: image.mimeType,
      dataUrl: 'data:' + image.mimeType + ';base64,' + Buffer.from(image.bytes).toString('base64'),
    }));
    if (!attachments.length) throw createToolError({
      tool: 'sam.media.vision', domain: 'media', reason: 'sam_media_vision_image_required',
      stage: 'validate', message: 'An image is required for visual analysis.',
      remediation: { message: 'Attach an image and retry.' },
    });
    const result = await runMediaModel({
      input: [{ role: 'user', content: String(prompt || 'Describe this image.'), images: attachments }],
      maxOutputTokens: 1800,
    });
    if (!result.text) throw createToolError({
      tool: 'sam.media.vision', domain: 'media', reason: 'sam_media_vision_response_empty',
      stage: 'execute', message: 'The selected vision model returned an empty response.',
      remediation: { message: 'Retry the analysis or select another vision-capable model.' },
    });
    return result;
  } : null;
  const transcribeAudio = supportsAudioInput(model) && model.provider === 'gemini'
    ? async ({ bytes, mimeType, language, prompt }) => {
      const dataUrl = 'data:' + mimeType + ';base64,' + Buffer.from(bytes).toString('base64');
      const instruction = [prompt || 'Transcribe the spoken words faithfully.', language ? 'Language: ' + language : ''].filter(Boolean).join('\n');
      const result = await runMediaModel({
        input: [{ role: 'user', content: instruction, audio: [{ mimeType, dataUrl }] }],
        maxOutputTokens: 8192,
        timeoutMs: 120000,
      });
      if (!result.text) throw createToolError({
        tool: 'sam.media.transcribe', domain: 'media', reason: 'sam_audio_transcription_empty',
        stage: 'execute', message: 'The transcription provider returned no text.',
        remediation: { message: 'Retry the transcription or select another audio-capable model.' },
      });
      return { ...result, language: language || null, timing: 'untimed' };
    }
    : null;
  const trustedSamIdentity = await resolveShellSamIdentity({state});
  const procedureCatalog = primetech ? primetech.createProcedureCatalog() : EMPTY_PROCEDURE_CATALOG;
  const procedureOperationIds = procedureCatalog.list().flatMap(row => {
    if (!row.available) return [];
    const runtime = procedureCatalog.get(row.id, row.version).manifest.runtime;
    return runtime.kind === 'sam_operation' ? [runtime.operation] : [];
  });
  const samAdapter = createShellSamAdapter({
    state, trustedIdentity: trustedSamIdentity, procedureOperationIds,
    visionAnalyze, transcribeAudio, modelIdentity,
    authorize: request => approveToolExecution(request, state),
  });
  const procedureProjectRoot = path.resolve(state.projectRoot || state.cwd);
  const procedureHandler = samAdapter && primetech ? primetech.createPrimeTechProcedureHandler({
    catalog: procedureCatalog,
    projectRoot: procedureProjectRoot,
    receiptDir: path.join(procedureProjectRoot, '.agentsam', 'receipts'),
    invokeSamOperation: async (operation, input) => {
      if (!samAdapter.canInvokeProcedureOperation?.(operation)) return { ok: false, error: { code: 'sam_tool_unavailable' } };
      return samAdapter.invokeProcedureOperation(operation, input);
    },
    isCapabilityAvailable: operation => samAdapter.canInvokeProcedureOperation?.(operation) === true,
    invokeFileRuntime: request => samAdapter.invokeProcedureFile(request),
    invokeNativeTool: async (tool, input) => {
      if (!samAdapter.canInvoke(tool)) return { ok: false, error: { code: 'native_tool_unavailable' } };
      return samAdapter.invoke(tool, input);
    },
    isNativeToolAvailable: tool => samAdapter.canInvoke(tool) === true,
    authorizeProcedure: async request => (await approveToolExecution({
      capability_id: 'workflow.execute',
      input: { id: request.id, version: request.version, input_sha256: request.input_sha256 },
      descriptor: { side_effects: request.effect === 'read' ? 'none'
        : ['local_write', 'project_write', 'export', 'external_action'].includes(request.effect) ? 'project-write' : undefined },
    }, state)) === true,
  }) : null;
  const capabilityAdapter = createCapabilityAdapter({
    projectRoot: state.cwd,
    samAdapter,
    mcpD1Bridge: createMcpD1Bridge({home:state.home}),
    authorizeCapability: ({ capability, input }) => approveToolExecution({
      capability_id: capability.id,
      input,
      descriptor: { side_effects: capability.side_effects },
    }, state),
    handlers: procedureHandler ? { 'primetech.procedure.run': procedureHandler } : {},
  });

  // Reasoning/tier changes do not change the provider conversation's owner.
  const samePolicy = state.session && state.session.model_key === model.model_key;
  const previousProviderState = samePolicy ? (state.providerState || loadSessionContinuation(state.session)) : null;
  const previousUsageSnapshot = samePolicy ? state.session?.usage_snapshot : null;
  const accountId = readAccountSession({ home: state.home })?.account_id || null;
  let runtimeRunId = state.acpRunId || null;
  try {
    if (!state.acpRunId) runtimeRunId = await startRuntimeRun({
      projectRoot: state.projectRoot,
      account_id: accountId,
      mode: 'agent',
      model_key: model.model_key,
      reasoning_effort: preferences.reasoningEffort,
      service_tier: preferences.serviceTier,
    });
  } catch {
    runtimeRunId = null;
  }

  const activity = createInlineActivity({
    write: state.write,
    interactive: state.interactive,
    label: `Thinking · ${model.provider_model_id}`,
  });
  state.activity = activity;
  const presenter = createCliRuntimePresenter({ activity, write: state.write, state });
  mediaRunId = runtimeRunId || state.session?.id || undefined;
  mediaModelEventHandler = event => {
    presenter.handle(event);
    if (event?.type === 'usage.snapshot') state.usageSnapshot = event.payload;
  };
  const startingCostUsd = Number(state.session?.total_cost_usd || 0);
  const startingCostBreakdown = { ...state.session?.cost_breakdown_usd };
  const startedAt = Date.now();
  activity.start(`Thinking · ${model.provider_model_id}`);

  let result;
  try {
    result = await runResponsesAgent({
      provider,
      capabilityAdapter,
      cwd: state.cwd,
      prompt,
      ...(state.execSkill ? { skillInstructions: state.execSkill.instructions } : {}),
      ...(state.agentProfile !== undefined ? { agentProfile: state.agentProfile } : {}),
      onNotice: notice => writeLine(state.write, `  ! ${notice}`),
      model: model.model_key,
      modelRecord: model,
      reasoningEffort: preferences.reasoningEffort,
      serviceTier: preferences.serviceTier,
      // The interactive CLI turn is the main agentic engineering loop, not a
      // one-shot lookup -- the previous unconfigurable default (quick: 8
      // rounds) killed genuine multi-step work for no reason tied to risk,
      // cost, or progress. `agent` (128 rounds) is the right default here;
      // preferences.runMode leaves room for a future explicit override.
      runMode: preferences.runMode || 'agent',
      headlessCoding: state.interactive === false,
      previousProviderState,
      previousUsageSnapshot,
      cumulativeUsage: state.session?.cumulative_usage || null,
      autoCompact: state.session?.auto_compact !== false,
      onCompaction: result => { if (state.session) checkpointCompaction(state, model, result); },
      promptCacheKey: state.session?.id || undefined,
      hookRuntime: hookExperience.runtime,
      sessionId: state.session?.id || undefined,
      runId: runtimeRunId || state.session?.id || undefined,
      source: 'agentsam-cli',
      ...(state.hookSessionContext ? {
        contextItems: [{ kind: 'memory', ref: 'hook://session-start/context', priority: 96, content: state.hookSessionContext }],
      } : {}),
      onPreparedTurn: (capture) => {
        const destination = process.env.AGENTSAM_TURN1_AUDIT_FILE;
        if (!destination || state.turnOneCaptured) return;
        saveTurnOneLocally(destination,preparedTurnOne(capture));
        state.turnOneCaptured = true;
      },
      beforeRequest: (preflight) => approveModelRequest(preflight, state),
      beforeTool: (request) => capabilityAdapter.delegatesAuthorization(request.capability_id)
        ? true : approveToolExecution(request, state),
      emit(event) {
        presenter.handle(event);
        if (event?.type === 'usage.snapshot') state.usageSnapshot = event.payload;
      },
    });
  } catch (error) {
    activity.fail('Failed');
    state.activity = null;
    if (runtimeRunId && !state.acpRunId) {
      try {
        await finishRuntimeRun({
          projectRoot: state.projectRoot,
          id: runtimeRunId,
          status: 'failed',
          error_code: error?.code || 'interactive_error',
          error_message: error?.message || String(error),
          latency_ms: Date.now() - startedAt,
        });
      } catch { /* execution result remains primary */ }
    }
    throw error;
  }

  if (mediaUsage.calls > 0) {
    const prior = result.cumulative_usage || result.usage_snapshot?.cumulative || {};
    const cumulative = Object.fromEntries(
      ['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_tokens', 'reasoning_tokens']
        .map(key => [key, Math.max(0, Number(prior[key]) || 0) + mediaUsage[key]]),
    );
    const costBreakdown = Object.fromEntries(
      ['input', 'cached_input', 'cache_write', 'output'].map(key => [
        key, Math.max(0, Number(result.cost_breakdown_usd?.[key]) || 0) + mediaUsage.costBreakdown[key],
      ]),
    );
    result = {
      ...result,
      cumulative_usage: cumulative,
      usage_snapshot: result.usage_snapshot ? { ...result.usage_snapshot, cumulative } : result.usage_snapshot,
      total_cost_usd: Math.max(0, Number(result.total_cost_usd) || 0) + mediaUsage.totalCostUsd,
      cost_breakdown_usd: costBreakdown,
      media_analysis_usage: {
        calls: mediaUsage.calls,
        usage: {
          input_tokens: mediaUsage.input_tokens, output_tokens: mediaUsage.output_tokens,
          cached_input_tokens: mediaUsage.cached_input_tokens,
          cache_write_tokens: mediaUsage.cache_write_tokens, reasoning_tokens: mediaUsage.reasoning_tokens,
        },
        cost_usd: mediaUsage.totalCostUsd,
      },
    };
  }

    activity.succeed(result.tool_receipts?.length ? `Done · ${result.tool_receipts.length} tool call${result.tool_receipts.length === 1 ? '' : 's'}` : 'Done');
  state.activity = null;

  const compacted = presenter.compactionReceipt();
  if (compacted) writeLine(state.write, compacted);

  if (result.output_text) {
    writeLine(state.write, '');
    writeLine(state.write, result.output_text);
    writeLine(state.write, '');
  }

  state.usageSnapshot = result.usage_snapshot;
  state.providerState = result.provider_state || null;
  state.lastTurnElapsedMs = Date.now() - startedAt;
  if (runtimeRunId && !state.acpRunId) {
    try {
      await finishRuntimeRun({
        projectRoot: state.projectRoot,
        id: runtimeRunId,
        status: 'completed',
        actual_service_tier: result.actual_service_tier,
        usage: result.cumulative_usage || result.usage_snapshot?.cumulative || {},
        cost_usd: result.total_cost_usd || 0,
        latency_ms: Date.now() - startedAt,
      });
      if (presenter.state.lastCompaction) {
        await recordRuntimeCompaction({
          projectRoot: state.projectRoot,
          account_id: accountId,
          agent_run_id: runtimeRunId,
          session_id: state.session?.id,
          provider: model.provider,
          model_key: model.model_key,
          tokens_before: presenter.state.lastCompaction.tokens_before,
          tokens_after: presenter.state.lastCompaction.tokens_after,
          summary_text: presenter.state.lastCompaction.summary_text || '',
          source_kind: model.provider === 'ollama' ? 'filesystem' : 'api',
          metadata: { verification: resolved.verification, compaction_id: presenter.state.lastCompaction.compaction_id || null },
        });
      }
    } catch { /* local telemetry persistence is best-effort */ }
  }
  if (state.session) {
    persistSession(state, {
      status: 'active',
      model_key: model.model_key,
      provider_model_id: result.model,
      reasoning_effort: result.reasoning_effort,
      requested_service_tier: result.requested_service_tier,
      actual_service_tier: result.actual_service_tier,
      provider_state: { provider: model.provider, ...(result.provider_state || {}) },
      usage_snapshot: result.usage_snapshot,
      cumulative_usage: result.cumulative_usage,
      latest_compaction: result.compaction || state.session.latest_compaction,
      total_cost_usd: startingCostUsd + Number(result.total_cost_usd || 0),
      cost_breakdown_usd: Object.fromEntries(['input', 'cached_input', 'cache_write', 'output'].map((key) => [
        key, Number(startingCostBreakdown[key] || 0) + Number(result.cost_breakdown_usd?.[key] || 0),
      ])),
      last_error: null,
      agent_run_id: runtimeRunId || state.session.agent_run_id,
    });
    await syncShellSessions(state);
  }

  const identity = resolveShellIdentity(state);
  writeLine(state.write, renderCliFooter({
    projectName: identity.project,
    branch: identity.branch,
    cwd: compactCwd(state.cwd),
    model: result.model || model.provider_model_id,
    provider: model.provider,
    effort: result.reasoning_effort,
    usageSnapshot: result.usage_snapshot,
    tier: result.actual_service_tier,
    elapsedMs: state.lastTurnElapsedMs,
  }));
  writeLine(state.write, '');
  state.wroteTurnFooter = true;
  return result;
}

export function normalizeShellCommandTokens(inputTokens = []) {
  let tokens = [...inputTokens];
  if (tokens[0]?.toLowerCase() === 'agentsam') {
    tokens = tokens.slice(1);
    if (!tokens.length) tokens = ['help'];
    const entry = getCliCommand(tokens[0]);
    if (entry) tokens[0] = '/' + entry.id;
  }

  if (!tokens[0]?.startsWith('/')) {
    const bare = String(tokens[0] || '').toLowerCase();
    const commonVerbs = [
      'help', 'exit', 'quit', 'clear', 'status', 'models', 'model',
      'whoami', 'login', 'logout', 'cf', 'cloudflare', 'db', 'tunnel', 'connections', 'rc',
      'connect', 'usage', 'session', 'providers', 'credentials', 'cheatsheet',
      'settings', 'logs', 'hooks', 'hook', 'plan', 'goap',
      'git', 'diff', 'pwd', 'cd', 'fast', 'flex', 'standard', 'reasoning',
    ];
    if (commonVerbs.includes(bare)) {
      tokens[0] = bare === 'cheatsheet' ? '/cheat-sheet' : `/${bare}`;
    }
    if (bare === 'cheat-sheet') tokens[0] = '/cheat-sheet';
  }
  return tokens;
}

/** Invoke the existing process entry point, preserving flag/exit semantics and
 * the workspace without interpreting shell syntax or sending text to a model. */
export async function dispatchCatalogCommand(command, args, state) {
  const entry = getCliCommand(command);
  if (!entry) return false;
  const invoke = state.runCliCommand || ((argv, options) => spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../cli.js', import.meta.url)), ...argv],
    options,
  ));
  const result = await withSelectorInput(state, () => invoke([entry.id, ...args], {
    cwd: state.cwd,
    env: state.home ? { ...process.env, HOME: state.home } : process.env,
    shell: false,
    ...(state.interactive && process.stdin.isTTY && process.stdout.isTTY
      ? { stdio: 'inherit' }
      : { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }),
  }));
  if (result?.stdout) state.write(String(result.stdout));
  if (result?.stderr) (state.errorWrite || process.stderr.write.bind(process.stderr))(String(result.stderr));
  if (result?.error) throw result.error;
  state.commandExitCode = Number.isInteger(result?.status) ? result.status : 1;
  if (state.commandExitCode !== 0 && state.interactive && !args.includes('--json')) writeLine(state.write, '  Command exited ' + (result?.status ?? result?.signal ?? 'with an error'));
  return true;
}

export async function dispatchShellLine(line, state = {}) {
  let tokens = tokenizeShellLine(line);
  const write = state.write || ((text) => process.stdout.write(text));
  state.write = write;
  state.commandExitCode = 0;
  state.cwd = path.resolve(state.cwd || process.cwd());
  state.projectRoot ||= findCliProjectRoot(state.cwd);
  if (!tokens.length) return { handled: true, exit: false, cwd: state.cwd };

  const prefixed = tokens[0]?.toLowerCase() === 'agentsam';
  tokens = normalizeShellCommandTokens(tokens);

  const [command, ...args] = tokens;
  try {
    if (prefixed && command.startsWith('/') && !['/help','/login','/logout'].includes(command) &&
        await dispatchCatalogCommand(command.slice(1), args, state)) {
      return { handled: true, exit: false, cwd: state.cwd, exitCode: state.commandExitCode };
    }
    switch (command.toLowerCase()) {
      case '/':
      case '/menu':
        await withSelectorInput(state, () => showCommandPicker(state));
        break;
      case '/help':
        await runHelp(args, { write, interactive: state.interactive });
        break;
      case '/exit':
      case '/quit':
        return { handled: true, exit: true, cwd: state.cwd };
      case '/model': {
        if (!state.interactive) {
          const current = selectedModel(state.cwd, state, { allowAutoUnresolved: true });
          writeLine(write, '  Current model: ' + (current.model?.model_key || 'auto') + ' · reasoning ' + (current.preferences.reasoningEffort || 'auto'));
          writeLine(write, '  Open agentsam shell and use /model to select; agentsam models --all lists choices.');
          break;
        }
        try {
          const configured = await withSelectorInput(state, () =>
            configureCliPreferences({ cwd: state.cwd, firstRun: false, section: 'model', home: state.home, env: state.env || process.env, modelStatusOptions: { ...(state.providerFetchImpl ? { providerFetchImpl: state.providerFetchImpl } : {}), ...(state.accountFetchImpl ? { accountFetchImpl: state.accountFetchImpl } : {}) } }));
          state.cwd = configured.identity.root;
          state.projectRoot = findCliProjectRoot(state.cwd);
          applyModelSelection(state, configured.preferences);
          const eff = state.hookEffectiveConfig;
          writeLine(write, `  ◆ model → ${eff.model_key || 'auto'} · reasoning ${eff.reasoning_effort || 'auto'} · ${eff.requested_service_tier}`);
        } catch (error) {
          if (error?.code !== 'AGENTSAM_SETUP_CANCELLED') throw error;
          writeLine(write, '  Model setup cancelled; saved and effective model were left unchanged.');
        }
        break;
      }
      case '/reasoning':
        await withSelectorInput(state, () => chooseReasoning(state.cwd, args, state));
        break;
      case '/fast':
        setServiceTier(state.cwd, 'fast', write, state);
        break;
      case '/flex':
        setServiceTier(state.cwd, 'flex', write, state);
        break;
      case '/standard':
        setServiceTier(state.cwd, 'default', write, state);
        break;
      case '/compact':
        await runInteractiveCompaction(args, state);
        break;
      case '/context':
        if (args[0] === 'repo' || args[0] === 'git') await runContext(['--cwd', state.cwd, ...args.slice(1)]);
        else write(renderContextEconomics(buildContextEconomicsReport(state.cwd, {
          activeInputTokens: state.usageSnapshot?.current_context?.input_tokens,
          estimateKind: state.usageSnapshot?.estimate_kind,
          autoCompact: state.session?.auto_compact,
        })));
        break;
      case '/status':
        await runStatus(args, { cwd: state.cwd });
        break;
      case '/models':
        await withSelectorInput(state, () =>
          runModels(args, { cwd: state.cwd, write, home: state.home, interactive: state.interactive, env: state.env || process.env, ...(state.providerFetchImpl ? { providerFetchImpl: state.providerFetchImpl } : {}), ...(state.accountFetchImpl ? { accountFetchImpl: state.accountFetchImpl } : {}) }));
        break;
      case '/hooks':
      case '/hook': {
        const hookCommand = args[0] || 'status';
        await runHooks(args.length ? args : ['status'], { cwd: state.cwd, write, home: state.home, hooks: state.codeHooks });
        if (['init', 'enable', 'disable'].includes(hookCommand)) {
          if (state.hookExperience && state.hookSessionStarted) {
            await state.hookExperience.runtime.dispatch('session_end', {
              status: 'reloading_hooks',
              elapsed_ms: state.session ? localSessionElapsedMs(state.session) : 0,
            }, { session_id: state.session?.id, source: 'agentsam-cli' }, { cwd: state.cwd });
          }
          state.hookExperience = null;
          state.hookSessionStarted = false;
        }
        break;
      }
      case '/providers':
        await withSelectorInput(state, () =>
          runProviders(args, { write, home: state.home, interactive: state.interactive }));
        state.modelInventory = null; // provider change invalidates model inventory
        break;
      case '/credentials':
      case '/credential':
        await runCredentials(args.length ? args : ['audit'], { write, home: state.home });
        break;
      case '/cheat-sheet':
      case '/cheatsheet':
        runCheatSheet(args, { write, version: pkg.version });
        break;
      case '/login':
        await runLogin(args, { write, home: state.home });
        break;
      case '/logout':
        await runLogout(args, { write, home: state.home });
        if (state.session) write(renderSessionReceipt(state.session));
        break;
      case '/whoami':
        await runWhoami(args, { write, home: state.home });
        break;
      case '/session':
        if (args.length) { await dispatchCatalogCommand('session', args, state); break; }
        if (state.session) write(renderSessionReceipt(state.session));
        else writeLine(write, '  No persistent session is active in this shell invocation.');
        break;
      case '/usage':
        write(renderUsagePanel({
          session: state.session,
          usage: state.usageSnapshot || state.session?.usage_snapshot,
          provider: state.providerState?.provider || state.session?.provider,
          model: state.providerState?.model || state.session?.model,
          effort: state.providerState?.reasoning_effort || state.session?.reasoning_effort,
          tier: state.providerState?.service_tier || state.session?.service_tier,
          estimateKind: state.usageSnapshot?.estimate_kind,
          elapsedMs: state.session ? localSessionElapsedMs(state.session) : null,
          cost: state.usageSnapshot?.cumulative?.cost_usd ?? state.session?.cumulative_usage?.cost_usd,
        }));
        break;
      case '/cf':
      case '/cloudflare':
        await runCloudflare(args.length ? args : ['commands'], { cwd: state.cwd, write });
        break;
      case '/connections':
      case '/connect':
        await runConnections(args, { cwd: state.cwd, write, home: state.home });
        break;
      case '/rc':
        await runRc(args, { cwd: state.cwd, write, home: state.home });
        break;
      case '/tunnel':
        await runTunnel(args, { cwd: state.cwd, write, home: state.home, interactive: state.interactive });
        break;
      case '/settings': {
        try {
          const configured = await withSelectorInput(state, () =>
            configureCliPreferences({ cwd: state.cwd, firstRun: false, home: state.home }));
          state.cwd = configured.identity.root;
          state.projectRoot = findCliProjectRoot(state.cwd);
          applyModelSelection(state, configured.preferences);
        } catch (error) {
          if (error?.code !== 'AGENTSAM_SETUP_CANCELLED') throw error;
          writeLine(write, '  Settings cancelled; saved and effective settings were left unchanged.');
        }
        break;
      }
      case '/pwd':
        writeLine(write, state.cwd);
        break;
      case '/cd': {
        const destination = args.length ? args.join(' ') : process.env.HOME || process.env.USERPROFILE || state.cwd;
        const next = path.resolve(state.cwd, destination);
        if (!fs.existsSync(next) || !fs.statSync(next).isDirectory()) throw usageError(`directory not found: ${next}`, { command: 'agentsam shell' });
        const nextRoot = findCliProjectRoot(next);
        if (nextRoot !== (state.projectRoot || findCliProjectRoot(state.cwd))) {
          if (state.session) {
            persistSession(state, { status: 'paused', active_elapsed_ms: localSessionElapsedMs(state.session), active_started_at: null });
            state.session = createLocalSession({ cwd: next, project_root: nextRoot, account_id:readAccountSession({home:state.home})?.account_id || null }, { projectRoot: nextRoot, home: state.home });
          }
          state.projectRoot = nextRoot;
          state.usageSnapshot = null;
          state.providerState = null;
        }
        state.cwd = next;
        state.identity = null;
        state.identityCwd = null;
        writeLine(write, state.cwd);
        break;
      }
      case '/git':
        spawnGit(state.cwd, args.length ? args : ['status', '--short', '--branch']);
        break;
      case '/diff': {
        const result = spawnSync('git', ['diff', '--no-color', ...args], { cwd: state.cwd, encoding: 'utf8', shell: false });
        if (result.error) throw result.error;
        if (result.status !== 0 && !String(result.stdout || '').trim()) {
          throw processError(String(result.stderr || `git exited ${result.status}`).trim(), { command: 'agentsam shell', nativeExitCode: result.status });
        }
        write(renderDiffPreview(result.stdout || ''));
        break;
      }
      case '/db':
        await runDb(args.length ? args : ['status'], { cwd: state.projectRoot || state.cwd, write });
        break;
      case '/agent':
        if (!args.length || ['help', '--help', '-h', 'list', 'discover', 'run'].includes(args[0])) {
          await dispatchCatalogCommand('agent', args.length ? args : ['--help'], state);
        } else {
          await (state.runModelTurn || runInteractiveModelTurn)(args.join(' '), state);
        }
        break;
      case '/plan':
        await runPlan(args, { cwd: state.projectRoot || state.cwd, write, interactive: false });
        break;
      case '/goap': {
        const sub = args[0]?.startsWith('-') ? 'status' : (args[0] || 'status');
        const rest = args[0]?.startsWith('-') ? args : args.slice(1);
        await runGoap(sub, { cwd: state.projectRoot || state.cwd, home: state.home, args: rest,
          json: rest.includes('--json'), write, interactive: false });
        break;
      }
      case '/logs':
        await showLocalLogs(state.cwd, write);
        break;
      case '/deploy':
        await runDeploy(parseDeployOptions(args, state.cwd));
        break;
      case '/clear':
        write('\x1b[2J\x1b[H');
        break;
      default:
        if (!command.startsWith('/')) {
          await runInteractiveModelTurn(line, state);
          break;
        }
        if (await dispatchCatalogCommand(command.slice(1), args, state)) break;
        {
          // Explicit slash → portable skill registry (no D1 / R2 / subagents).
          const skillRuntime = new SkillRuntime({
            registry: new SkillRegistry({ home: state.home }),
            contentResolver: new SkillContentResolver(),
          });
          const skillResult = await skillRuntime.invoke({ input: line });
          if (skillResult.matched) {
            const interactiveStatuses = new Set(['needs_input', 'needs_approval', 'blocked']);
            if (
              state.interactive &&
              interactiveStatuses.has(skillResult.interaction?.status) &&
              skillResult.interaction?.prompt
            ) {
              const choice = await presentAgentSamInteraction(skillResult.interaction, {
                write,
                interactive: state.interactive,
              });
              if (choice.action === 'create' || String(choice.value || '').startsWith('create')) {
                await handleSkillInteractionChoice(choice, { write, home: state.home });
              } else if (choice.action === 'list' || choice.value === 'list') {
                await handleSkillInteractionChoice(choice, { write, home: state.home });
              } else if (choice.action === 'install' || choice.value === 'install') {
                await handleSkillInteractionChoice(choice, { write, home: state.home });
              }
            } else if (skillResult.interaction?.prompt?.message) {
              for (const msgLine of String(skillResult.interaction.prompt.message).split('\n')) {
                writeLine(write, `  ${msgLine}`);
              }
            } else if (skillResult.modelInstructions?.content) {
              writeLine(write, `  skill ${skillResult.skill?.id} · ${skillResult.receipt?.checksum || 'resolved'}`);
              writeLine(write, `  (turn instructions ready · ${skillResult.tools?.length || 0} tools declared)`);
            }
            break;
          }
        }
        writeLine(write, `  Unknown Agent Sam command: ${command}`);
        writeLine(write, '  Type / or /help for available commands. Use /skills for installable slash skills.');
        return { handled: false, exit: false, cwd: state.cwd, exitCode: 2 };
    }
  } catch (error) {
    state.commandExitCode = error?.exitCode || 1;
    if (state.session) {
      persistSession(state, { last_error: diagnosticFromError(error, { source: 'shell', kind: 'interactive_error' }) });
    }
    if (!error?.reported) {
      for (const errorLine of renderCliError(error, { json: state.json === true }).split('\n')) writeLine(write, `  ${errorLine}`);
    }
  }
  const skipFooter = state.wroteTurnFooter;
  state.wroteTurnFooter = false;
  if (state.persistFooter && !skipFooter && !state.richPrompt) {
    writeLine(write, renderShellSessionFooter(state));
    writeLine(write, '');
  }
  return { handled: true, exit: false, cwd: state.cwd, ...(state.commandExitCode ? {exitCode: state.commandExitCode} : {}) };
}

export async function runShell(argv = [], options = {}) {
  const write = options.write || ((text) => process.stdout.write(text));
  const state = {
    cwd: path.resolve(options.cwd || process.cwd()),
    projectRoot: findCliProjectRoot(options.session?.project_root || options.cwd || process.cwd()),
    write,
    interactive: options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY),
    usageSnapshot: options.usageSnapshot || options.session?.usage_snapshot || null,
    providerState: null,
    session: options.session || null,
    home: options.home,
    providerFetchImpl: options.providerFetchImpl,
    codeHooks: options.hooks || null,
    persistFooter: options.persistFooter === true,
  };
  let sub = argv[0] || '';
  state.agentProfile = options.agentProfile;
  if (sub === '--agent-profile') {
    if (argv.length !== 2 || !argv[1] || argv[1].startsWith('--')) throw usageError('--agent-profile requires one preset name', { command: 'agentsam shell' });
    state.agentProfile = argv[1];
    sub = '';
  }
  hydrateSecureCredentials(process.env, { home: state.home });
  if (sub === 'list' || sub === 'status') { write(renderShellCatalog()); return; }
  if (sub === '--exec') {
    const value = (name) => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1]; };
    const promptFile = value('--prompt-file');
    const directPrompt = value('--prompt');
    if (Boolean(promptFile) === Boolean(directPrompt)) throw usageError('Supply exactly one of --prompt-file or --prompt. For interactive work, run agentsam shell.', { command: 'agentsam exec --prompt <text>' });
    const requestedCwd = value('--cwd');
    const modelKey = value('--model');
    const approvalMode = value('--approval-mode') || 'pending';
    const credentialSource = value('--credential-source');
    if (credentialSource && !['machine', 'account_vault'].includes(credentialSource)) throw usageError('credential-source must be machine or account_vault', { command: 'agentsam exec' });
    state.execCredentialSource = credentialSource;
    const expectedAccount = value('--expected-account');
    const acpRunId = value('--acp-run-id');
    const requestedSessionId = value('--session-id');
    if (expectedAccount || acpRunId) {
      if (!expectedAccount || !/^[A-Za-z0-9_-]{1,128}$/.test(expectedAccount) || !acpRunId || !/^arun_[A-Za-z0-9_-]+$/.test(acpRunId)) throw processError('acp_runtime_account_mismatch', { command: 'agentsam shell' });
      if (credentialSource === 'machine') throw usageError('Hosted ACP cannot use machine-local provider credentials.', { command: 'agentsam exec' });
      if (approvalMode !== 'pending') throw processError('acp_runtime_requires_pending_approval', { command: 'agentsam shell' });
      state.acpRunId = acpRunId;
      state.expectedAccount = expectedAccount;
    }
    if (!['prompt', 'pending', 'owner'].includes(approvalMode)) throw new TypeError('approval-mode must be prompt, pending or owner');
    if (approvalMode === 'owner' && !readAccountSession({home:state.home})?.account_id) throw new TypeError('approval-mode owner requires a signed-in account (agentsam login)');
    if (approvalMode === 'prompt' && !process.stdin.isTTY) throw new TypeError('approval-mode prompt requires a terminal');
    if (requestedCwd) {
      if (!fs.existsSync(requestedCwd) || !fs.statSync(requestedCwd).isDirectory()) throw new TypeError('exec workspace directory not found');
      state.cwd = fs.realpathSync(requestedCwd);
      state.projectRoot = findCliProjectRoot(state.cwd);
    }
    const prompt = promptFile ? fs.readFileSync(path.resolve(state.cwd, promptFile), 'utf8') : directPrompt;
    if (!prompt.trim()) throw new TypeError('exec prompt is empty');
    if (prompt.length > 200000) throw new TypeError('exec prompt exceeds 200000 characters');
    const allowedFlags = new Set(['--exec', '--prompt-file', '--prompt', '--cwd', '--model', '--reasoning-effort', '--service-tier', '--approval-mode', '--credential-source', '--expected-account', '--acp-run-id', '--session-id', '--skill', '--agent-profile', '--json']);
    for (let i = 1; i < argv.length; i++) {
      if (argv[i] === '--json' || argv[i] === '--require-spend-control') continue;
      if (!allowedFlags.has(argv[i]) || argv[i] === '--exec') throw new TypeError(`unknown exec argument: ${argv[i]}`);
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new TypeError(`exec option requires value: ${argv[i]}`);
      i++;
    }
    if (requestedSessionId) {
      const accountId = readAccountSession({ home: state.home })?.account_id || null;
      if (expectedAccount && accountId !== expectedAccount) throw processError('acp_runtime_account_mismatch', { command: 'agentsam exec' });
      // Use the same project storage root and account as the canonical local
      // session database. Never import a legacy file into a different workspace.
      state.projectRoot = resolveSessionStorageRoot({ cwd: state.cwd }, { home: state.home, projectRoot: state.projectRoot });
      const session = loadScopedLocalSession(requestedSessionId, { home: state.home, cwd: state.cwd, projectRoot: state.projectRoot, accountId });
      if (!session || session.project_root !== state.projectRoot || session.account_id !== accountId) {
        throw processError('session_not_found_or_scope_mismatch', { command: 'agentsam exec' });
      }
      state.session = session;
      state.usageSnapshot = session.usage_snapshot || null;
    }
    state.requireSpendControl = argv.includes('--require-spend-control');
    if (state.requireSpendControl && !state.acpRunId) throw new Error('spend_control_run_required');
    state.interactive = false;
    state.persistFooter = false;
    if (modelKey) state.execModelKey = modelKey;
    state.execReasoningEffort = value('--reasoning-effort');
    state.execServiceTier = value('--service-tier');
    state.execApprovalMode = approvalMode;
    const selectedProfile = value('--agent-profile');
    if (selectedProfile) {
      resolveAgentProfile(state.cwd, selectedProfile);
      state.agentProfile = selectedProfile;
    }
    const selectedSkill = value('--skill');
    if (selectedSkill) state.execSkill = await resolveExecutionSkill(selectedSkill, new SkillRegistry({ home: state.home }));
    const json = argv.includes('--json');
    // A headless call cannot click an approval dialog. Local exact project
    // grants apply only to non-hosted runs; owner identity never implies consent.
    // Hosted ACP side effects require separate, run-bound authorization.
    if (json) state.write = () => {};
    state.standaloneExec = !requestedSessionId && !state.acpRunId;
    let result;
    let spendRoot;
    try {
      result = await runInteractiveModelTurn(prompt, state);
    } catch (error) {
      try {
        await state.finishStandaloneSpendRoot?.('failed', error?.code || 'exec_failed');
      } catch (completionError) {
        throw new AggregateError([error, completionError],
          `exec_failed_and_spend_root_completion_unverified:${state.hostedSpendRunId || 'unknown'}`, { cause: error });
      }
      throw error;
    }
    spendRoot = await state.finishStandaloneSpendRoot?.(result?.ok === false || result?.status === 'failed' ? 'failed' : 'completed',
      result?.ok === false || result?.status === 'failed' ? 'exec_failed' : undefined);
    if (state.acpRunId && (!result || !result.model || typeof result.output_text !== 'string')) throw processError('acp_agent_result_missing', { command: 'agentsam shell' });
    const payload = {
      schema: 'agentsam.exec.v1',
      ...(state.session ? { session_id: state.session.id } : {}),
      ...(state.acpRunId ? { run_id: state.acpRunId, account_id: expectedAccount } : {}),
      ...(spendRoot ? { spend_root_id: spendRoot.id, spend_root_status: spendRoot.status } : {}),
      ok: result?.ok !== false && result?.status !== 'failed',
      status: result?.status || 'turn_completed',
      cwd: state.cwd,
      output: result?.output_text || '',
      model: result?.model || null,
      usage: result?.usage_snapshot || null,
      cost_usd: result?.total_cost_usd || 0,
      model_calls: result?.usage_snapshot?.cumulative?.model_calls ?? null,
      tool_receipts: result?.tool_receipts || [],
      agent_profile: result?.agent_profile || null,
      ...(state.execSkill ? { skill_receipt: state.execSkill.receipt } : {}),
      note: 'Turn completion is not proof that requested repository changes were accepted; inspect the receipts, changes and tests.',
    };
    if (json) write(JSON.stringify(payload) + '\n');
    return payload;
  }

  if (sub === '--command' || sub === '--once') {
    const line = argv.slice(1).join(' ');
    if (!line) throw usageError(`${sub} requires a slash command`, { command: 'agentsam shell' });
    const result = await dispatchShellLine(line, state);
    return { exitCode: result.exitCode || (result.handled ? 0 : 2) };
  }
  if (sub) throw usageError(`unknown shell option: ${sub}`, { command: 'agentsam shell' });
  if (options.skill) state.execSkill = await resolveExecutionSkill(options.skill, new SkillRegistry({ home: state.home }));

  if (state.session) {
    state.cwd = path.resolve(state.session.cwd || state.cwd);
    state.session = saveLocalSession({
      ...state.session,
      status: 'active',
      cwd: state.cwd,
      active_started_at: new Date().toISOString(),
    }, { home: state.home, projectRoot: state.projectRoot });
    state.usageSnapshot = state.session.usage_snapshot || state.usageSnapshot;
  } else {
    const preferences = readCliPreferences(state.cwd) || {};
    state.session = createLocalSession({
      cwd: state.cwd,
      project_root: state.projectRoot,
      account_id: readAccountSession({home:state.home})?.account_id || null,
      status: 'active',
      model_key: preferences.modelPreference !== 'auto' ? preferences.modelPreference : null,
      reasoning_effort: preferences.reasoningEffort !== 'auto' ? preferences.reasoningEffort : null,
      requested_service_tier: preferences.serviceTier || 'default',
    }, { home: state.home, projectRoot: state.projectRoot });
  }

  await syncShellSessions(state);
  if (options.intro !== 'quiet') {
    write(renderShellCatalog());
    writeLine(write, '  Interactive shell ready. Type / for the command picker; /exit to return to your host shell.\n');
  }
  state.persistFooter = options.persistFooter !== false;
  const richPrompt = state.richPrompt = Boolean(process.stdin.isTTY && process.stdout.isTTY) && typeof options.prompt !== 'function' && typeof options.prompt !== 'string';
  if (!richPrompt) { writeLine(write, renderShellSessionFooter(state)); writeLine(write, ''); }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY) });
  state.rl = rl;
  let promptTextRef = () => renderShellPrompt(state.cwd);
  const restorePaste = installPasteCollapse(rl, { output: process.stdout });
  const menuCommands = (() => {
    try {
      return [...SLASH_COMMANDS, ...skillSlashCommands(new SkillRegistry({ home: state.home }).list())];
    } catch { return SLASH_COMMANDS; }
  })();
  const promptBox = state.promptBox = richPrompt ? installPromptBox(rl, {
    output: process.stdout,
    commands: menuCommands,
    getStatus: () => {
      const preferences = readCliPreferences(state.cwd) || {};
      const model = state.hookEffectiveConfig?.model_key || state.session?.provider_model_id || state.session?.model_key || (preferences.modelPreference && preferences.modelPreference !== 'auto' ? preferences.modelPreference : 'auto model');
      return { model, cwd: compactCwd(state.cwd),
        reasoning: state.hookEffectiveConfig?.reasoning_effort || preferences.reasoningEffort,
        processing: state.hookEffectiveConfig?.requested_service_tier || preferences.serviceTier };
    },
  }) : null;
  let interrupted = false;
  let lastSigintAt = 0;
  const SIGINT_EXIT_WINDOW_MS = 2000;
  rl.on('SIGINT', () => {
    const now = Date.now();
    if (now - lastSigintAt < SIGINT_EXIT_WINDOW_MS) {
      // Second Ctrl+C within the window: actually exit, matching the
      // near-universal CLI convention (bash, node REPL, Claude Code, Codex).
      interrupted = true;
      rl.close();
      return;
    }
    // First Ctrl+C: cancel the current line/prompt only, matching what the
    // footer already tells the user ("ctrl-c to cancel"). A single press
    // used to close the whole session outright -- that's the discrepancy
    // being fixed here, not the intended behavior.
    lastSigintAt = now;
    write('\n  (Ctrl+C again within 2s to exit)\n');
    rl.line = '';
    rl.cursor = 0;
    if (rl.terminal) { rl.setPrompt(promptTextRef()); rl.prompt(); promptBox?.redraw(); }
  });
  const promptText = () => {
    if (typeof options.prompt === 'function') return options.prompt(state);
    if (typeof options.prompt === 'string' && options.prompt) return options.prompt;
    return richPrompt ? renderInputPrompt() : renderShellPrompt(state.cwd);
  };
  promptTextRef = promptText;
  try {
    if (rl.terminal) { rl.setPrompt(promptText()); rl.prompt(); promptBox?.redraw(); }
    for await (const line of rl) {
      recordSessionInput(state, line);
      const result = await dispatchShellLine(line, state);
      if (result.exit) { rl.close(); break; }
      if (process.stdin.isPaused()) {
        process.stdin.resume();
      }
      if (rl.terminal) { rl.setPrompt(promptText()); rl.prompt(); promptBox?.redraw(); }
    }
  } finally {
    promptBox?.uninstall();
    restorePaste();
    state.rl = null;
  }
  if (state.hookExperience && state.hookSessionStarted) {
    try {
      await state.hookExperience.runtime.dispatch('session_end', {
        status: interrupted ? 'interrupted' : 'paused',
        elapsed_ms: state.session ? localSessionElapsedMs(state.session) : 0,
        cumulative_usage: state.session?.cumulative_usage || {},
      }, {
        session_id: state.session?.id,
        source: 'agentsam-cli',
      }, { cwd: state.cwd });
    } catch (error) {
      writeLine(write, `  Hook cleanup warning: ${error?.message || error}`);
    }
  }
  if (state.session) {
    const activeElapsedMs = localSessionElapsedMs(state.session);
    persistSession(state, {
      status: interrupted ? 'interrupted' : 'paused',
      cwd: state.cwd,
      active_elapsed_ms: activeElapsedMs,
      active_started_at: null,
    });
    await syncShellSessions(state);
    if (options.receipt !== false) write(renderSessionReceipt(state.session));
  }
  return state.session;
}
