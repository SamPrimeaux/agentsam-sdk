import { isStandaloneKnowledgeQuestion } from './intent.js';
import { resolveAgentProfile, agentProfileReceipt } from './profile.js';
import { compileToolSchema, restoreOptionalArguments } from '../providers/tool-schema.js';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { agentInstructionsAutoloadEnabled, NO_AGENT_INSTRUCTIONS } from '../lib/agent-instructions.js';
import { assessContextUsage, compileAgentInstructions, createContextBudget, estimateContextTokens, truncateResultText, resolveProjectContext, buildProjectCard } from '../context/index.js';
import { getModelRecord, calculateModelCost, loadModelPolicy } from '../models/index.js';
import { searchToolCards, hydrateToolSchemas } from '../tools/index.js';
import { createAgentEvent } from '../telemetry/index.js';
import { diagnosticFromError } from '../errors/index.js';
import { createToolError } from '@inneranimalmedia/agentsam-errors';
import { runAgentSamModelTurn } from './model-turn.js';
import { createToolRoundGuard } from './tool-round-policy.js';
import {
  createHookedCapabilityAdapter,
  createHookedProviderAdapter,
  ensureHookRuntime,
} from '../../packages/agentsam-hooks/src/index.js';

const RUNTIME_OWNED_KEYS = new Set(['account_id', 'user_id', 'tenant_id', 'workspace_id', 'connection_id', 'runtime_lease_id', 'execution_id']);

function clean(value) { return value == null ? '' : String(value).trim(); }
function hash(value) { return `sha256:${createHash('sha256').update(String(value)).digest('hex')}`; }
function event(emit, type, payload, runId) { if (typeof emit === 'function') emit(createAgentEvent(type, payload, { runId })); }

export function capabilityFunctionName(id) {
  const source = clean(id).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'capability';
  if (source.length <= 58) return `as_${source}`;
  return `as_${source.slice(0, 45)}_${createHash('sha256').update(source).digest('hex').slice(0, 10)}`;
}

// A turn's tool surface is a relevance-scored, maxTools-capped subset of the
// full capability catalog (see buildAgentToolSurface). Provider conversation
// state (previousResponseId) can carry a tool name from an earlier turn into
// a later turn whose narrower surface no longer hydrated that capability, so
// the model can legitimately call a real, executable capability whose alias
// simply isn't in *this round's* toolSurface.aliases map. Before treating
// that as an unrecognized/hallucinated call, check it against the adapter's
// full executable catalog: if the alias resolves to a real, currently
// invocable capability, honor it rather than failing a legitimate call.
export function resolveCapabilityFallback(capabilityAdapter, aliasName) {
  if (!capabilityAdapter?.toolDescriptors) return null;
  const fullCatalog = capabilityAdapter.toolDescriptors({ includeUnavailable: false });
  const descriptor = fullCatalog.find((row) => capabilityFunctionName(row.name) === aliasName);
  if (!descriptor) return null;
  return { capabilityId: descriptor.name, descriptor };
}

function userMessage(text) {
  return { role: 'user', content: [{ type: 'input_text', text: String(text) }] };
}

function modelBudget(record, policyOverride = null) {
  const windowTokens = Number(record?.context_window);
  if (!Number.isFinite(windowTokens) || windowTokens <= 0) return null;
  const policy = { ...(record.context_policy || {}), ...(policyOverride || {}) };
  return createContextBudget({
    windowTokens,
    targetInputTokens: policy.target_input_tokens,
    compactAtTokens: policy.compact_at_tokens,
    interveneAtTokens: policy.intervene_at_tokens,
    maxNormalInputTokens: policy.max_normal_input_tokens,
    pricingThresholdTokens: policy.pricing_threshold_tokens,
    maxCumulativeInputTokens: policy.max_cumulative_input_tokens,
    safetyMarginTokens: policy.safety_margin_tokens,
  });
}

const UNKNOWN_WINDOW_CONTEXT_LIMITS = Object.freeze({
  maxSystemChars: 32_000,
  maxEvidenceChars: 48_000,
  maxItemChars: 16_000,
});

function resolveUnknownWindowContext(cwd, card, contextItems = [], ruleOptions = {}) {
  const rules = agentInstructionsAutoloadEnabled(cwd, ruleOptions)
    ? compileAgentInstructions(cwd, { ...ruleOptions, maxChars: UNKNOWN_WINDOW_CONTEXT_LIMITS.maxSystemChars, warn: true })
    : NO_AGENT_INSTRUCTIONS;
  let remainingEvidenceChars = UNKNOWN_WINDOW_CONTEXT_LIMITS.maxEvidenceChars;
  const included = card ? [{
    kind: 'repo',
    ref: 'project://card',
    priority: 100,
    content: card.content,
    chars: card.content.length,
  }] : [];
  const deferred = [];

  for (const item of contextItems) {
    const ref = clean(item?.ref) || 'context://anonymous';
    if (remainingEvidenceChars <= 0) {
      deferred.push(ref);
      continue;
    }
    const source = String(item?.content ?? '');
    if (!source) continue;
    const maxChars = Math.max(1, Math.min(UNKNOWN_WINDOW_CONTEXT_LIMITS.maxItemChars, remainingEvidenceChars));
    const bounded = truncateResultText(source, maxChars);
    included.push(Object.freeze({
      ...item,
      ref,
      content: bounded.text,
      chars: bounded.chars,
      ...(bounded.truncated ? { truncated: true, source_chars: bounded.source_chars } : {}),
    }));
    remainingEvidenceChars -= bounded.chars;
    if (bounded.truncated) deferred.push(ref + '#remainder');
  }

  const evidenceChars = UNKNOWN_WINDOW_CONTEXT_LIMITS.maxEvidenceChars - remainingEvidenceChars;
  return Object.freeze({
    objective_window_known: false,
    rules,
    items: Object.freeze(included),
    receipt: Object.freeze({
      estimate_kind: 'local',
      window_tokens: null,
      utilization_ratio: null,
      pressure: 'unknown',
      system_chars: rules.chars,
      evidence_chars: evidenceChars,
      sources_considered: contextItems.length + (card ? 1 : 0),
      sources_included: included.length,
      sources_deferred: deferred.length,
      deferred_refs: Object.freeze(deferred),
      fallback_policy: 'bounded_unknown_model_window',
    }),
  });
}

export function buildAgentToolSurface(capabilityAdapter, objective, options = {}) {
  if (!capabilityAdapter?.toolDescriptors) throw new TypeError('capabilityAdapter.toolDescriptors is required');
  const catalog = capabilityAdapter.toolDescriptors({ includeUnavailable: false });
  const maxTools = options.maxTools ?? (options.headlessCoding ? 12 : 8);
  // These are the four bootstrap calls required for progressive, typed
  // discovery. Keyword ranking may otherwise hide describe/status/invoke.
  // Headless coding cannot discover source boundaries without its bounded
  // workspace file reader. Reserve one of the advertised slots rather than
  // letting keyword matching replace reading with a write tool. Expose the
  // exact source-hash patch operation as well as full-file replacement,
  // leaving two default slots for task-specific tools.
  const bootstrapIds = ['capability.search','capability.describe','capability.status','capability.invoke',
    ...(options.headlessCoding ? ['workspace.list','workspace.search','workspace.read','workspace.write','test.run','workspace.patch'] : [])];
  const bootstrap = bootstrapIds.map(id=>catalog.find(row=>row.name===id)).filter(Boolean).slice(0,maxTools);
  const remaining = catalog.filter(row=>!bootstrapIds.includes(row.name));
  const remainingSlots = Math.max(0,maxTools-bootstrap.length);
  const searched = remainingSlots ? searchToolCards(remaining, objective, {
    maxItems: remainingSlots, maxChars: options.maxCardChars ?? 24_000,
  }) : {cards:[],receipt:{returned_items:0,chars:0}};
  const selected = [...bootstrap.map(row=>row.name),...searched.cards.map(card=>card.tool)];
  const hydrated = hydrateToolSchemas(catalog, selected, { maxTools, maxChars: options.maxSchemaChars ?? 40_000 });
  const aliases = new Map();
  const tools = hydrated.tools.map((descriptor) => {
    const alias = capabilityFunctionName(descriptor.name);
    aliases.set(alias, descriptor.name);
    return Object.freeze({
      type: 'function',
      name: alias,
      description: descriptor.description,
      parameters: ['openai', 'grok', 'gemini'].includes(options.schemaProvider)
        ? compileToolSchema({ provider: options.schemaProvider, canonicalSchema: descriptor.input_schema, strict: descriptor.strict !== false, name: alias }).providerSchema
        : descriptor.input_schema || { type: 'object', properties: {}, required: [], additionalProperties: false },
      strict: descriptor.strict !== false,
    });
  });
  return Object.freeze({
    tools: Object.freeze(tools),
    aliases,
    descriptors: Object.freeze(hydrated.tools),
    receipt: Object.freeze({
      catalog_tools: catalog.length,
      cards_returned: searched.receipt.returned_items + bootstrap.length,
      card_chars: searched.receipt.chars,
      hydrated_tools: hydrated.receipt.hydrated_tools,
      hydrated_schema_chars: tools.reduce((sum, tool) => sum + JSON.stringify(tool.parameters).length, 0),
      deferred_tools: Object.freeze(hydrated.receipt.deferred_tools),
    }),
  });
}

function sanitizeToolInput(value, descriptor, cwd) {
  const parsed = value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
  for (const key of RUNTIME_OWNED_KEYS) delete parsed[key];
  const properties = descriptor?.input_schema?.properties || {};
  if (Object.hasOwn(properties, 'cwd')) parsed.cwd = cwd;
  return parsed;
}

function parseArguments(value) {
  if (!clean(value)) return {};
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('arguments must be an object');
    return parsed;
  } catch (error) { throw new Error(`invalid_tool_arguments:${error?.message || error}`); }
}

function boundedToolOutput(value, callId, maxChars) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  const ref = `tool:${callId}`;
  const digest = hash(serialized);
  if (serialized.length <= maxChars) return Object.freeze({ ref, hash: digest, source_chars: serialized.length, chars: serialized.length, truncated: false, output: serialized });
  const bounded = truncateResultText(serialized, maxChars);
  return Object.freeze({
    ref,
    hash: digest,
    source_chars: serialized.length,
    chars: bounded.chars,
    truncated: true,
    output: JSON.stringify({ ref, hash: digest, truncated: true, source_chars: serialized.length, excerpt: bounded.text }),
  });
}

function toolResultCharBudget(activeTokens, budget) {
  if (!budget) return 48_000;
  if (!Number.isFinite(activeTokens) || activeTokens < 0) return budget.maxToolResultChars;
  const reserveTokens = 4_000;
  const headroomTokens = Math.max(256, budget.maxNormalInputTokens - Math.ceil(activeTokens) - reserveTokens);
  return Math.max(1_024, Math.min(budget.maxToolResultChars, Math.floor(headroomTokens * budget.charsPerToken)));
}

function projectedInputTokens({ instructions, input, toolSurface, priorActiveTokens, budget }) {
  const inputChars = typeof input === 'string' ? input.length : JSON.stringify(input ?? '').length;
  const charsPerToken = budget?.charsPerToken || 4;
  const newTokens = estimateContextTokens(String(instructions || '').length + inputChars + toolSurface.receipt.hydrated_schema_chars, charsPerToken);
  return Math.max(newTokens, Number.isFinite(priorActiveTokens) ? Math.ceil(priorActiveTokens) + newTokens : newTokens);
}

function assertEconomicPreflight(projectedTokens, budget, allowOverride) {
  if (!budget || allowOverride) return;
  if (budget.pricingThresholdTokens != null && projectedTokens > budget.pricingThresholdTokens) {
    throw new Error(`context_preflight_pricing_threshold:${projectedTokens}>${budget.pricingThresholdTokens}`);
  }
  if (projectedTokens >= budget.maxNormalInputTokens) throw new Error(`context_preflight_max_normal:${projectedTokens}>=${budget.maxNormalInputTokens}`);
  if (projectedTokens >= budget.compactAtTokens) throw new Error(`context_preflight_compaction_required:${projectedTokens}>=${budget.compactAtTokens}`);
}

function cumulativeInputTokens(usage) {
  return Math.max(0, Math.floor(Number(usage?.cumulative?.input_tokens ?? usage?.input_tokens ?? 0)));
}

function toolOutputInput(outputs) {
  return outputs.map((row) => ({
    type: 'function_call_output',
    call_id: row.call_id,
    output: typeof row.output === 'string' ? row.output : JSON.stringify(row.output ?? null),
  }));
}

async function runAgentSamTurnCore(options = {}) {
  const provider = options.provider;
  if (!provider?.create || !provider?.continueWithToolOutputs) throw new TypeError('Responses provider adapter is required');
  if (!options.capabilityAdapter) throw new TypeError('capabilityAdapter is required');
  // Keep provider wire-format handling behind the inference-only boundary.
  // This runner owns context, authorization, and the tool loop; the model
  // adapter only returns a normalized turn (the raw provider response is
  // retained below for continuation bookkeeping).
  const modelTurn = async (request) => {
    const turn = await runAgentSamModelTurn(request);
    return turn.raw;
  };
  const cwd = path.resolve(options.cwd || process.cwd());
  const objective = clean(options.prompt);
  if (!objective) throw new TypeError('prompt is required');
  const baseRecord = options.modelRecord || getModelRecord(options.model);
  if (!baseRecord) throw new RangeError(`unknown model: ${options.model}`);
  const reasoningEffort = clean(options.reasoningEffort || 'auto');
  const serviceTier = clean(options.serviceTier || 'default');
  const dynamicPolicy = options.modelPolicy || (options.policyDb
    ? await loadModelPolicy(options.policyDb, { provider: baseRecord.provider, modelKey: baseRecord.model_key })
    : null);
  const record = dynamicPolicy
    ? Object.freeze({ ...baseRecord, context_policy: Object.freeze({ ...(baseRecord.context_policy || {}), ...dynamicPolicy }) })
    : baseRecord;
  const budget = modelBudget(record, dynamicPolicy);
  const skillInstructions = clean(options.skillInstructions);
  const profile = options.resolvedAgentProfile;
  const generalQuestion = options.instructions == null && !skillInstructions
    && isStandaloneKnowledgeQuestion(objective);
  const projectContext = profile.context === 'project' || (profile.context === 'auto' && !generalQuestion);
  const toolsEnabled = profile.tools === 'discover' || (profile.tools === 'auto' && projectContext);
  const profileReceipt = Object.freeze({
    ...agentProfileReceipt(profile),
    effective_context: options.instructions != null ? 'explicit_instructions' : projectContext ? 'project' : 'conversation',
    effective_tools: toolsEnabled ? 'discover' : 'none',
    profile_instructions_included: options.instructions == null && Boolean(profile.instructions),
  });
  // Hosts may supply null for strict tenant isolation, or a vetted per-user file.
  const ruleOptions = {
    ...(Object.hasOwn(options, 'globalFilename') ? { globalFilename: options.globalFilename } : {}),
    autoloadInstructions: (projectContext || toolsEnabled || options.autoloadInstructions === true) && agentInstructionsAutoloadEnabled(cwd, options),
  };
  let instructions;
  let resolvedContext = null;
  if (options.instructions == null) {
    const card = projectContext ? buildProjectCard(cwd, {
      activeTaskId: options.activeTaskId || options.taskId,
      lockedBy: options.lockedBy,
      checkpointSha: options.checkpointSha,
      beliefs: options.beliefs || options.workspaceState,
    }) : null;
    if (card || options.contextItems?.length || ruleOptions.autoloadInstructions) resolvedContext = budget
      ? resolveProjectContext({
          cwd,
          objective,
          budget,
          ...ruleOptions,
          items: [
            ...(card ? [{ kind: 'repo', ref: 'project://card', priority: 100, content: card.content }] : []),
            ...(options.contextItems || []),
          ],
        })
      : resolveUnknownWindowContext(cwd, card, options.contextItems || [], ruleOptions);
    const cardContent = resolvedContext?.items.find((i) => i.ref === 'project://card')?.content || '';
    const extraContent = (resolvedContext?.items || [])
      .filter((i) => i.ref !== 'project://card')
      .map((i) => i.content)
      .join('\n\n');
    const ruleContent = resolvedContext?.rules?.content || '';
    instructions = [profile.instructions ? 'Selected profile guidance (not authorization):\n' + profile.instructions : '', cardContent, extraContent, ruleContent, projectContext ? [
      'REPOSITORY NAVIGATION: The project card and lockedBy field describe the current conversation workspace, not a prohibition on user-authorized Git operations.',
      'When the user explicitly asks to work on another branch, worktree, or repository, inspect git status, git worktree list, and the destination before acting. Use approved terminal.exec with git -C <existing checkout> for targeted Git operations. Do not claim a workspace lock prevents inspection or modification.',
      'A branch already checked out by another worktree must be operated on from that worktree, not switched into this checkout. Do not force a checkout, discard uncommitted changes, or remove a worktree. If no safe checkout exists, use git worktree add only with appropriate authorization.',
      'The session cwd does not automatically change when git -C targets another checkout; describe that honestly. For edits requiring an alternate project-root capability, use an explicitly supported workspace/session selection and never imply terminal.exec changed the active project root.',
      'Respect individual tool approval and permission checks for writes, commits, and pushes. If a tool is unavailable or denied, describe that concrete limitation rather than inventing a blanket repository boundary.'
    ].join('\n') : ''].filter(Boolean).join('\n\n');
  } else {
    instructions = String(options.instructions);
  }
  // Explicit skill selection augments, never replaces, the host/repository rules.
  // The existing economic preflight counts these instructions before model I/O.
  for (const notice of resolvedContext?.rules?.warnings || []) {
    if (typeof options.onNotice === 'function') options.onNotice(notice);
  }
  if (skillInstructions) instructions = [`Selected procedural skill (not authorization):\n${skillInstructions}`, instructions].filter(Boolean).join('\n\n');
  const toolSurface = !toolsEnabled
    ? Object.freeze({
        tools: Object.freeze([]), aliases: new Map(), descriptors: Object.freeze([]),
        receipt: Object.freeze({ catalog_tools: 0, cards_returned: 0, card_chars: 0,
          hydrated_tools: 0, hydrated_schema_chars: 0, deferred_tools: Object.freeze([]),
          skipped_reason: profile.tools === 'none' ? 'profile_tools_disabled' : 'conversation_context' }),
      })
    : buildAgentToolSurface(options.capabilityAdapter, objective, { ...options, headlessCoding: projectContext && options.headlessCoding === true, schemaProvider: record.provider });
  const emit = options.emit;
  const runId = options.runId;
  event(emit, 'tool.search', toolSurface.receipt, runId);

  let previousResponseId = clean(options.previousResponseId || options.previousProviderState?.previous_response_id) || null;
  let providerState = options.previousProviderState && typeof options.previousProviderState === 'object'
    ? structuredClone(options.previousProviderState)
    : previousResponseId ? { previous_response_id: previousResponseId } : null;
  let priorActiveTokens = options.previousUsageSnapshot?.current_context?.input_tokens;
  let input = objective;
  const pendingCompactedInput = providerState?.compacted_input;
  if (!previousResponseId && Array.isArray(providerState?.compacted_input)) {
    input = [...providerState.compacted_input, userMessage(objective)];
    providerState = { ...providerState, compacted_input: undefined, compaction_input: undefined, has_compacted_input: undefined };
    priorActiveTokens = null;
  }
  let compacted = null;
  let projected = projectedInputTokens({ instructions, input, toolSurface, priorActiveTokens, budget });

  if (budget && projected >= budget.compactAtTokens && providerState && options.autoCompact !== false && typeof provider.compact === 'function') {
    compacted = await provider.compact({
      model: record.provider_model_id,
      modelRecord: record,
      previousResponseId,
      providerState,
      input: !previousResponseId && pendingCompactedInput ? pendingCompactedInput : undefined,
      instructions,
      promptCacheKey: options.promptCacheKey,
      tokensBefore: Number.isFinite(priorActiveTokens) ? priorActiveTokens : projected,
      emit,
      runId,
    });
    if (!Array.isArray(compacted.output) || !compacted.output.length) throw new Error('provider_compaction_output_missing');
    input = [...compacted.output, userMessage(objective)];
    // The returned output is the canonical input; do not prepend it again in the adapter.
    providerState = null;
    previousResponseId = null;
    if (typeof options.onCompaction === 'function') await options.onCompaction(compacted);
    priorActiveTokens = null;
    projected = projectedInputTokens({ instructions, input, toolSurface, priorActiveTokens, budget });
  }

  assertEconomicPreflight(projected, budget, options.allowEconomicOverride === true);
  const pressure = budget ? assessContextUsage(projected, budget) : null;
  const declaredMaxOutput = Number(record.max_output_tokens);
  const maxOutputTokens = Number.isInteger(options.maxOutputTokens) && options.maxOutputTokens > 0
    ? (Number.isFinite(declaredMaxOutput) && declaredMaxOutput > 0 ? Math.min(options.maxOutputTokens, declaredMaxOutput) : options.maxOutputTokens)
    : (Number.isFinite(declaredMaxOutput) && declaredMaxOutput > 0 ? Math.min(32_768, declaredMaxOutput) : 16_384);
  const projectedCost = record.pricing
    ? calculateModelCost(record, { input_tokens: projected, output_tokens: maxOutputTokens }, { serviceTier })
    : null;
  if (Number.isFinite(options.maxCallCostUsd) && projectedCost && projectedCost.total_usd > options.maxCallCostUsd) {
    throw new Error(`projected_call_cost_exceeds_budget:${projectedCost.total_usd.toFixed(6)}>${Number(options.maxCallCostUsd).toFixed(6)}`);
  }
  const preflight = Object.freeze({
    model: record.provider_model_id,
    reasoning_effort: reasoningEffort,
    service_tier: serviceTier,
    estimated_input_tokens: projected,
    max_output_tokens: maxOutputTokens,
    projected_max_call_cost_usd: projectedCost?.total_usd ?? null,
    pricing_threshold_tokens: budget?.pricingThresholdTokens ?? null,
    tokens_until_pricing_threshold: pressure?.tokensUntilPricingThreshold ?? null,
    compacted_before_turn: Boolean(compacted),
    estimate_kind: 'local',
  });
  if (typeof options.beforeRequest === 'function') {
    const approved = await options.beforeRequest(preflight);
    if (approved === false) throw new Error('model_request_not_approved');
  }
  event(emit, 'context.snapshot', {
    estimate_kind: 'local',
    estimated_input_tokens: projected,
    window_tokens: budget?.windowTokens ?? null,
    utilization_ratio: pressure?.utilizationRatio ?? null,
    pricing_threshold_tokens: budget?.pricingThresholdTokens ?? null,
    tokens_until_pricing_threshold: pressure?.tokensUntilPricingThreshold ?? null,
    pressure: pressure?.stage ?? 'unknown',
    projected_max_call_cost_usd: projectedCost?.total_usd ?? null,
    tool_surface: toolSurface.receipt,
    resolver_receipt: resolvedContext?.receipt || null,
    agent_profile: profileReceipt,
  }, runId);

  let cumulativeUsage = options.cumulativeUsage || null;
  let observedCumulativeInput = Number(cumulativeUsage?.input_tokens || 0);
  const observeCumulativeInput = (snapshot) => {
    const reported = Number(snapshot?.cumulative?.input_tokens);
    if (Number.isFinite(reported) && reported >= 0) observedCumulativeInput = Math.max(observedCumulativeInput, reported);
    else {
      const perCall = Number(snapshot?.input_tokens || 0);
      if (Number.isFinite(perCall) && perCall > 0) observedCumulativeInput += perCall;
    }
    return observedCumulativeInput;
  };
  if (compacted?.usage_delta || compacted?.usage) {
    const delta = compacted.usage_delta || compacted.usage;
    cumulativeUsage = Object.fromEntries(['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_tokens', 'reasoning_tokens'].map(key => [key, Number(cumulativeUsage?.[key] || 0) + Number(delta[key] || 0)]));
  }
  let totalCostUsd = 0;
  const costBreakdownUsd = { input: 0, cached_input: 0, cache_write: 0, output: 0 };
  const continuationCompactions = [];
  let continuationGuardTriggered = false;
  const accumulateCost = (cost) => {
    totalCostUsd += Number(cost?.total_usd || 0);
    for (const key of Object.keys(costBreakdownUsd)) costBreakdownUsd[key] += Number(cost?.components_usd?.[key] || 0);
  };
  accumulateCost(compacted?.cost);
  if (typeof options.onPreparedTurn === 'function') {
    await options.onPreparedTurn({
      source: 'cli-agent', provider: record.provider, model: record.provider_model_id,
      instructions, messages: input, tools: toolSurface.tools,
      context_receipt: resolvedContext?.receipt || null,
      agent_profile: profileReceipt,
      instruction_receipt: resolvedContext?.rules ? {
        hash: resolvedContext.rules.hash,
        chars: resolvedContext.rules.chars,
        budget_chars: resolvedContext.rules.budget_chars,
        sources: resolvedContext.rules.sources,
      } : null,
    });
  }
  let response = await modelTurn({
    provider,
    model: record.provider_model_id,
    modelRecord: record,
    input,
    instructions,
    reasoningEffort,
    serviceTier,
    autoCompact: options.autoCompact,
    tools: toolSurface.tools,
    previousResponseId: previousResponseId || undefined,
    providerState,
    maxOutputTokens,
    promptCacheKey: options.promptCacheKey,
    cumulativeUsage,
    emit,
    runId,
  });
  accumulateCost(response.cost);
  observeCumulativeInput(response.usage_snapshot);
  providerState = response.provider_state || (response.response_id ? { previous_response_id: response.response_id } : providerState);
  cumulativeUsage = response.usage_snapshot?.cumulative || cumulativeUsage;

  const toolReceipts = [];
  const toolRoundGuard = createToolRoundGuard(options);
  const { maxToolRounds, maxNoProgressRounds } = toolRoundGuard;
  const runStartedAt = Date.now();
  let toolCallCount = 0;
  while (response.tool_calls?.length) {
    toolRoundGuard.beginRound();
    toolCallCount += response.tool_calls.length;
    const roundSignatureParts = [];
    const outputs = [];
    const activeTokens = response.usage_snapshot?.current_context?.input_tokens;
    const maxToolChars = toolResultCharBudget(activeTokens, budget);
    for (const call of response.tool_calls) {
      if (!toolsEnabled) {
        const error = new Error('tool_call_disabled_by_profile:' + call.name);
        error.code = 'AGENTSAM_PROFILE_TOOLS_DISABLED';
        throw error;
      }
      let capabilityId = toolSurface.aliases.get(call.name);
      let descriptor = capabilityId ? toolSurface.descriptors.find((row) => row.name === capabilityId) : null;
      if (!capabilityId) {
        const fallback = resolveCapabilityFallback(options.capabilityAdapter, call.name);
        if (fallback) { capabilityId = fallback.capabilityId; descriptor = fallback.descriptor; }
      }
      if (!capabilityId) throw new Error(`unrecognized_tool_call:${call.name}`);
      const args = sanitizeToolInput(restoreOptionalArguments(parseArguments(call.arguments), descriptor?.input_schema), descriptor, cwd);
      roundSignatureParts.push(`${capabilityId}:${JSON.stringify(args)}`);
      if (typeof options.beforeTool === 'function') {
        const approved = await options.beforeTool({
          call_id: call.call_id,
          capability_id: capabilityId,
          descriptor: descriptor ? { ...descriptor, input_schema: undefined } : null,
          input: args,
          cwd,
        });
        if (approved === false) {
          const denied = createToolError({
            tool: capabilityId,
            reason: 'tool_permission_denied',
            stage: 'authorize',
            message: `tool_execution_not_approved:${capabilityId}`,
          });
          denied.legacy_code = 'AGENTSAM_TOOL_NOT_APPROVED';
          const diagnostic = diagnosticFromError(denied, { source: 'tool', kind: 'tool_execution_denied' });
          event(emit, 'tool.failed', { call_id: call.call_id, capability_id: capabilityId, error: diagnostic }, runId);
          event(emit, 'error.observed', { ...diagnostic, call_id: call.call_id, capability_id: capabilityId }, runId);
          throw denied;
        }
      }
      event(emit, 'tool.started', { call_id: call.call_id, capability_id: capabilityId }, runId);
      try {
        const value = await options.capabilityAdapter.invoke(capabilityId, args);
        const bounded = boundedToolOutput(value, call.call_id, maxToolChars);
        toolReceipts.push(Object.freeze({ call_id: call.call_id, capability_id: capabilityId, ...bounded, output: undefined }));
        outputs.push({ call_id: call.call_id, output: bounded.output });
        event(emit, 'tool.completed', {
          call_id: call.call_id,
          capability_id: capabilityId,
          result_ref: bounded.ref,
          result_hash: bounded.hash,
          result_chars: bounded.chars,
          source_chars: bounded.source_chars,
          truncated: bounded.truncated,
        }, runId);
      } catch (error) {
        // A delegated capability can pause at its actual authorization boundary.
        // Preserve that control outcome instead of sending it to the model as an ordinary tool failure.
        if (error?.approval?.status === 'pending') throw error;
        const diagnostic = diagnosticFromError(error, { source: 'tool', kind: 'tool_execution_error' });
        event(emit, 'tool.failed', { call_id: call.call_id, capability_id: capabilityId, error: diagnostic }, runId);
        event(emit, 'error.observed', { ...diagnostic, call_id: call.call_id, capability_id: capabilityId }, runId);
        outputs.push({ call_id: call.call_id, output: JSON.stringify({ ok: false, error: diagnostic }) });
      }
    }
    const roundSignature = roundSignatureParts.slice().sort().join('|');
    toolRoundGuard.observeRoundSignature(roundSignature);
    const nextCumulativeInput = Math.max(cumulativeInputTokens(response.usage_snapshot), observedCumulativeInput);
    const cumulativeLimit = budget?.maxCumulativeInputTokens ?? null;
    const guardrailCrossed = cumulativeLimit != null && nextCumulativeInput > cumulativeLimit;
    if (guardrailCrossed && !options.allowEconomicOverride && continuationGuardTriggered) {
      throw new Error(`cumulative_input_guardrail_exceeded:${nextCumulativeInput}>${cumulativeLimit}`);
    }

    if (guardrailCrossed && !options.allowEconomicOverride && !continuationGuardTriggered) {
      if (typeof provider.compact !== 'function') {
        throw new Error(`cumulative_input_compaction_unavailable:${nextCumulativeInput}>${cumulativeLimit}`);
      }
      const midTurnCompaction = await provider.compact({
        model: record.provider_model_id,
        modelRecord: record,
        previousResponseId: response.response_id,
        providerState: response.provider_state || providerState,
        instructions,
        promptCacheKey: options.promptCacheKey,
        tokensBefore: response.usage_snapshot?.current_context?.input_tokens || nextCumulativeInput,
        emit,
        runId,
      });
      if (!Array.isArray(midTurnCompaction.output) || !midTurnCompaction.output.length) throw new Error('provider_compaction_output_missing');
      continuationCompactions.push(midTurnCompaction);
      accumulateCost(midTurnCompaction.cost);
      const delta = midTurnCompaction.usage_delta || midTurnCompaction.usage;
      if (delta) {
        cumulativeUsage = Object.fromEntries(['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_tokens', 'reasoning_tokens'].map(key => [key, Number(cumulativeUsage?.[key] || 0) + Number(delta[key] || 0)]));
      }
      continuationGuardTriggered = true;
      response = await modelTurn({
        provider,
        model: record.provider_model_id,
        modelRecord: record,
        input: [...midTurnCompaction.output, ...toolOutputInput(outputs)],
        instructions,
        reasoningEffort,
        serviceTier,
        autoCompact: options.autoCompact,
        tools: toolSurface.tools,
        maxOutputTokens,
        promptCacheKey: options.promptCacheKey,
        cumulativeUsage,
        emit,
        runId,
      });
    } else {
      response = await modelTurn({
        provider,
        model: record.provider_model_id,
        previousResponseId: response.response_id,
        providerState: response.provider_state || providerState,
        modelRecord: record,
        toolOutputs: outputs,
        instructions,
        reasoningEffort,
        serviceTier,
        autoCompact: options.autoCompact,
        tools: toolSurface.tools,
        maxOutputTokens,
        promptCacheKey: options.promptCacheKey,
        cumulativeUsage,
        emit,
        runId,
      });
    }
    accumulateCost(response.cost);
    providerState = response.provider_state || (response.response_id ? { previous_response_id: response.response_id } : providerState);
    observeCumulativeInput(response.usage_snapshot);
    cumulativeUsage = response.usage_snapshot?.cumulative || cumulativeUsage;
  }

  const active = response.usage_snapshot?.current_context?.input_tokens ?? 0;
  const finalPressure = budget ? assessContextUsage(active, budget) : null;
  event(emit, 'context.snapshot', {
    estimate_kind: 'provider',
    active_input_tokens: active,
    window_tokens: budget?.windowTokens ?? null,
    utilization_ratio: finalPressure?.utilizationRatio ?? null,
    pricing_threshold_tokens: budget?.pricingThresholdTokens ?? null,
    tokens_until_pricing_threshold: finalPressure?.tokensUntilPricingThreshold ?? null,
    pressure: finalPressure?.stage ?? 'unknown',
    compact_before_next_turn: finalPressure?.shouldCompact ?? false,
  }, runId);

  return Object.freeze({
    output_text: response.output_text || '',
    response_id: response.response_id,
    model: record.provider_model_id,
    reasoning_effort: reasoningEffort,
    requested_service_tier: serviceTier,
    actual_service_tier: response.actual_service_tier,
    usage_snapshot: response.usage_snapshot,
    cumulative_usage: cumulativeUsage,
    total_cost_usd: totalCostUsd,
    cost_breakdown_usd: Object.freeze({ ...costBreakdownUsd }),
    tool_surface: toolSurface.receipt,
    agent_profile: profileReceipt,
    tool_receipts: Object.freeze(toolReceipts),
    run_budget: Object.freeze({
      run_mode: options.runMode || 'quick',
      max_tool_rounds: maxToolRounds,
      tool_rounds: toolRoundGuard.rounds,
      tool_calls: toolCallCount,
      elapsed_ms: Date.now() - runStartedAt,
      max_no_progress_rounds: maxNoProgressRounds,
    }),
    compaction: compacted ? { compaction_id: compacted.compaction_id, provider: record.provider, model: record.provider_model_id, created_at: new Date().toISOString(), usage: compacted.usage_delta || compacted.usage || {}, cost_usd: compacted.cost?.total_usd || 0 } : null,
    continuation_compactions: Object.freeze(continuationCompactions.map((row) => ({ compaction_id: row.compaction_id, provider: record.provider, model: record.provider_model_id, usage: row.usage_delta || row.usage || {}, cost_usd: row.cost?.total_usd || 0 }))),
    compacted_before_turn: Boolean(compacted),
    provider_state: providerState,
    continuation: Object.freeze({
      previous_response_id: response.response_id || providerState?.previous_response_id || null,
      provider_state: providerState,
      usage_snapshot: response.usage_snapshot,
      compact_before_next_turn: finalPressure?.shouldCompact ?? false,
    }),
  });
}

function hookInvocation(options = {}) {
  return {
    session_id: options.sessionId,
    run_id: options.runId,
    turn_id: options.turnId,
    message_id: options.messageId,
    agent_id: options.agentId,
    source: options.source || 'agentsam-sdk',
    metadata: options.hookMetadata,
  };
}

/**
 * Provider-neutral AgentSam turn with optional lifecycle instrumentation.
 *
 * Passing `hookRuntime` (or a plain `hooks` registry) instruments the model
 * and capability adapters without teaching the orchestration loop any
 * provider, MCP, LSP, or sub-agent wire format. An agent_stop hook may request
 * another bounded turn; continuation reuses provider state and cumulative
 * usage instead of constructing a hidden second session.
 */
export async function runAgentSamTurn(options = {}) {
  const resolvedAgentProfile = resolveAgentProfile(options.cwd || process.cwd(), options.agentProfile);
  options = { ...options, resolvedAgentProfile };
  const hookSource = options.hookRuntime || options.hooks;
  if (!hookSource) return runAgentSamTurnCore(options);

  const hookRuntime = ensureHookRuntime(hookSource);
  const hookReceipts = [];
  // Use a per-turn forwarding port, not a global observer: concurrent runs
  // cannot mix receipts, and existing runtime observers remain intact.
  const hooks = {
    register: (...args) => hookRuntime.register(...args),
    async dispatch(...args) {
      const dispatched = await hookRuntime.dispatch(...args);
      hookReceipts.push(...dispatched.receipts);
      return dispatched;
    },
  };
  const cwd = path.resolve(options.cwd || process.cwd());
  const invocation = hookInvocation(options);
  const submitted = await hooks.dispatch('user_prompt_submitted', {
    prompt: clean(options.prompt),
    cwd,
  }, invocation, { cwd });
  const submittedPrompt = clean(submitted.input.prompt);
  if (!submittedPrompt) throw new TypeError('prompt is required');
  const transformed = await hooks.dispatch('user_prompt_transformed', {
    original_prompt: clean(options.prompt),
    transformed_prompt: submittedPrompt,
    cwd,
  }, invocation, { cwd });
  const prompt = clean(transformed.input.transformed_prompt);
  if (!prompt) throw new TypeError('transformed prompt is required');
  const additionalContext = [submitted.output.additional_context, transformed.output.additional_context]
    .filter(Boolean).join('\n\n');
  const instrumented = {
    ...options,
    prompt,
    provider: createHookedProviderAdapter(options.provider, {
      hookRuntime: hooks,
      invocation,
      cwd,
      requestPermission: options.requestPermission,
      maxRetries: options.maxHookRetries,
    }),
    capabilityAdapter: createHookedCapabilityAdapter(options.capabilityAdapter, {
      hookRuntime: hooks,
      invocation,
      cwd,
      requestPermission: options.requestPermission,
      maxRetries: options.maxHookRetries,
    }),
    ...(additionalContext && options.instructions != null
      ? { instructions: [String(options.instructions), additionalContext].filter(Boolean).join('\n\n') }
      : {}),
    ...(additionalContext && options.instructions == null
      ? {
          contextItems: [
            ...(options.contextItems || []),
            { kind: 'memory', ref: 'hook://user-prompt/context', priority: 95, content: additionalContext },
          ],
        }
      : {}),
  };

  const maxContinuations = Number.isInteger(options.maxHookContinuations)
    ? Math.max(0, Math.min(options.maxHookContinuations, 8))
    : 4;
  let current = instrumented;
  let result;
  let totalCost = 0;
  let totalRounds = 0;
  let totalCalls = 0;
  let totalElapsedMs = 0;
  let hookContinuations = 0;
  const costBreakdown = { input: 0, cached_input: 0, cache_write: 0, output: 0 };
  const allToolReceipts = [];
  const allContinuationCompactions = [];

  for (let continuationIndex = 0; ; continuationIndex += 1) {
    result = await runAgentSamTurnCore(current);
    totalCost += Number(result.total_cost_usd || 0);
    totalRounds += Number(result.run_budget?.tool_rounds || 0);
    totalCalls += Number(result.run_budget?.tool_calls || 0);
    totalElapsedMs += Number(result.run_budget?.elapsed_ms || 0);
    for (const key of Object.keys(costBreakdown)) costBreakdown[key] += Number(result.cost_breakdown_usd?.[key] || 0);
    allToolReceipts.push(...(result.tool_receipts || []));
    allContinuationCompactions.push(...(result.continuation_compactions || []));
    const stopped = await hooks.dispatch('agent_stop', {
      stop_reason: result.output_text ? 'completed' : 'no_output',
      stop_hook_active: continuationIndex > 0,
      output_text: result.output_text,
      continuation_index: continuationIndex,
      run_budget: result.run_budget,
    }, invocation, { cwd });
    if (stopped.output.decision !== 'block') break;
    if (continuationIndex >= maxContinuations) throw new Error(`hook_continuation_limit_exceeded:${maxContinuations}`);
    const reason = clean(stopped.output.reason);
    if (!reason) throw new Error('hook_continuation_reason_required');
    hookContinuations += 1;
    current = {
      ...instrumented,
      prompt: reason,
      previousProviderState: result.provider_state,
      previousUsageSnapshot: result.usage_snapshot,
      cumulativeUsage: result.cumulative_usage,
    };
  }

  return Object.freeze({
    ...result,
    ...(submitted.output.suppress_output === true || transformed.output.suppress_output === true
      ? { output_text: '', suppressed_by_hook: true } : {}),
    total_cost_usd: totalCost,
    cost_breakdown_usd: Object.freeze(costBreakdown),
    tool_receipts: Object.freeze(allToolReceipts),
    continuation_compactions: Object.freeze(allContinuationCompactions),
    run_budget: Object.freeze({
      ...result.run_budget,
      tool_rounds: totalRounds,
      tool_calls: totalCalls,
      elapsed_ms: totalElapsedMs,
      hook_continuations: hookContinuations,
      max_hook_continuations: maxContinuations,
    }),
    hook_receipts: Object.freeze(hookReceipts),
  });
}

/** @deprecated Use runAgentSamTurn(). */
export const runResponsesAgent = runAgentSamTurn;
