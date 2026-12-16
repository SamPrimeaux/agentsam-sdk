/**
 * Workers AI accounting for the explicitly bound AGENTSAM_WAI execution lane.
 * Token usage is captured from the binding response; neuron estimates use the
 * published Cloudflare rate card and are always labelled as estimates.
 */

export const WORKERS_AI_PRICING_SOURCE = "https://developers.cloudflare.com/workers-ai/platform/pricing/";
export const WORKERS_AI_PRICING_AS_OF = "2026-12-14";
export const WORKERS_AI_NEURON_USD_PER_1000 = 0.011;
/** Cloudflare plan/account allocation; never subtract this per AgentSam customer account. */
export const WORKERS_AI_DAILY_FREE_NEURONS = 10_000;

export type WorkersAIUsage = {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  providerRequestId: string | null;
  providerReportedNeurons: number | null;
};

export type WorkersAIUnits = {
  audioSeconds?: number;
  characters?: number;
  conversionTokens?: number;
};

export type WorkersAINeuronEstimate = {
  status: "estimated" | "provider_reported" | "unpriced_model" | "unreported";
  inputNeurons: number;
  cachedInputNeurons: number;
  outputNeurons: number;
  cacheSavingsNeurons: number;
  totalNeurons: number;
  estimatedCostUsd: number;
  costBasis: string;
  pricingSource: string | null;
  pricingAsOf: string | null;
  paidBillingMethodRequired: boolean | null;
};

type ModelRate = {
  inputNeuronsPerMillion?: number;
  cachedInputNeuronsPerMillion?: number;
  outputNeuronsPerMillion?: number;
  audioNeuronsPerMinute?: number;
  charactersNeuronsPerThousand?: number;
  paidBillingMethodRequired?: boolean;
};

/** Rate-card snapshot from Cloudflare's pricing page last updated 2026-12-14. */
export const WORKERS_AI_MODEL_RATES: Readonly<Record<string, ModelRate>> = Object.freeze({
  "@cf/qwen/qwen2.5-coder-32b-instruct": { inputNeuronsPerMillion: 60_000, outputNeuronsPerMillion: 90_909 },
  "@cf/moonshotai/kimi-k2.7-code": { inputNeuronsPerMillion: 86_364, cachedInputNeuronsPerMillion: 17_273, outputNeuronsPerMillion: 363_636, paidBillingMethodRequired: true },
  "@cf/moonshotai/kimi-k2.5": { inputNeuronsPerMillion: 54_545, cachedInputNeuronsPerMillion: 9_091, outputNeuronsPerMillion: 272_727 },
  "@cf/moonshotai/kimi-k2.6": { inputNeuronsPerMillion: 86_364, cachedInputNeuronsPerMillion: 14_545, outputNeuronsPerMillion: 363_636, paidBillingMethodRequired: true },
  "@cf/zai-org/glm-5.2": { inputNeuronsPerMillion: 127_273, cachedInputNeuronsPerMillion: 23_636, outputNeuronsPerMillion: 400_000, paidBillingMethodRequired: true },
  "@cf/zai-org/glm-5.3-flash": { inputNeuronsPerMillion: 13_636, cachedInputNeuronsPerMillion: 2_727, outputNeuronsPerMillion: 45_455, paidBillingMethodRequired: true },
  "@cf/deepseek-ai/deepseek-v4.1-flash-1017": { inputNeuronsPerMillion: 27_273, cachedInputNeuronsPerMillion: 545, outputNeuronsPerMillion: 109_091, paidBillingMethodRequired: true },
  "@cf/deepseek-ai/deepseek-v4.1-flash-1214": { inputNeuronsPerMillion: 27_273, cachedInputNeuronsPerMillion: 545, outputNeuronsPerMillion: 109_091, paidBillingMethodRequired: true },
  "@cf/thinkingmachines/inkling-2-small": { inputNeuronsPerMillion: 27_273, cachedInputNeuronsPerMillion: 9_091, outputNeuronsPerMillion: 90_909, paidBillingMethodRequired: true },
  "@cf/zai-org/glm-5.3": { inputNeuronsPerMillion: 127_273, cachedInputNeuronsPerMillion: 23_636, outputNeuronsPerMillion: 400_000, paidBillingMethodRequired: true },
  "@cf/deepseek-ai/deepseek-v4-pro-0813": { inputNeuronsPerMillion: 120_000, cachedInputNeuronsPerMillion: 4_000, outputNeuronsPerMillion: 360_000, paidBillingMethodRequired: true },
  "@cf/deepseek-ai/deepseek-v4-flash-0731": { inputNeuronsPerMillion: 40_000, cachedInputNeuronsPerMillion: 1_273, outputNeuronsPerMillion: 120_000, paidBillingMethodRequired: true },
  "@cf/qwen/qwen3.8-27b": { inputNeuronsPerMillion: 40_909, outputNeuronsPerMillion: 290_909 },
  "@cf/openai/gpt-oss-120b": { inputNeuronsPerMillion: 31_818, outputNeuronsPerMillion: 68_182 },
  "@cf/meta/llama-4-scout-17b-16e-instruct": { inputNeuronsPerMillion: 24_545, outputNeuronsPerMillion: 77_273 },
  "@cf/meta/llama-3.2-11b-vision-instruct": { inputNeuronsPerMillion: 4_410, outputNeuronsPerMillion: 61_493 },
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": { inputNeuronsPerMillion: 26_668, outputNeuronsPerMillion: 204_805 },
  "@cf/openai/whisper-large-v3-turbo": { audioNeuronsPerMinute: 46.63 },
  "@cf/deepgram/aura-1": { charactersNeuronsPerThousand: 1_363.64 },
});

function usageEventId(): string {
  const random = globalThis.crypto?.randomUUID?.().replaceAll("-", "")
    || `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 18)}`;
  return `wai_${random.slice(0, 32)}`;
}

const nonNegative = (value: unknown): number => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
};

function firstNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (value == null || value === "") continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function normalizeWorkersAIUsage(response: unknown): WorkersAIUsage {
  const root = object(response);
  const result = object(root.result);
  const usage = object(root.usage ?? root.usage_delta ?? result.usage ?? result.usage_delta ?? object(root.response).usage);
  const promptDetails = object(usage.prompt_tokens_details ?? usage.input_tokens_details ?? usage.promptTokenDetails);
  const completionDetails = object(usage.completion_tokens_details ?? usage.output_tokens_details ?? usage.completionTokenDetails);
  const inputTokens = nonNegative(firstNumber(usage.prompt_tokens, usage.input_tokens, usage.inputTokens) ?? 0);
  const cachedInputTokens = Math.min(inputTokens, nonNegative(firstNumber(
    promptDetails.cached_tokens,
    promptDetails.cached_input_tokens,
    usage.cached_input_tokens,
    usage.cachedInputTokens,
  ) ?? 0));
  const cacheWriteTokens = nonNegative(firstNumber(
    promptDetails.cache_creation_input_tokens,
    usage.cache_write_tokens,
    usage.cache_creation_input_tokens,
  ) ?? 0);
  const outputTokens = nonNegative(firstNumber(usage.completion_tokens, usage.output_tokens, usage.outputTokens) ?? 0);
  const reasoningTokens = nonNegative(firstNumber(
    completionDetails.reasoning_tokens,
    completionDetails.reasoning,
    usage.reasoning_tokens,
  ) ?? 0);
  const totalTokens = nonNegative(firstNumber(usage.total_tokens, usage.totalTokens) ?? (inputTokens + outputTokens));
  const requestId = root.id ?? root.request_id ?? result.id ?? result.request_id;
  const providerReportedNeurons = firstNumber(
    root.total_neurons, root.totalNeurons, root.neurons,
    usage.total_neurons, usage.totalNeurons, usage.neurons,
  );
  return {
    inputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    providerRequestId: typeof requestId === "string" && requestId.trim() ? requestId.trim().slice(0, 180) : null,
    providerReportedNeurons,
  };
}

export function calculateWorkersAINeurons(
  modelId: string,
  usageInput: unknown,
  units: WorkersAIUnits = {},
): WorkersAINeuronEstimate {
  const usage = usageInput && typeof usageInput === "object" && "inputTokens" in (usageInput as object)
    ? usageInput as WorkersAIUsage
    : normalizeWorkersAIUsage(usageInput);
  const rate = WORKERS_AI_MODEL_RATES[modelId];
  const finish = (status: WorkersAINeuronEstimate["status"], values: Partial<WorkersAINeuronEstimate> = {}): WorkersAINeuronEstimate => ({
    status,
    inputNeurons: 0,
    cachedInputNeurons: 0,
    outputNeurons: 0,
    cacheSavingsNeurons: 0,
    totalNeurons: 0,
    estimatedCostUsd: 0,
    costBasis: status === "provider_reported" ? "cloudflare_workers_ai_provider_reported_neurons" : status === "estimated" ? "cloudflare_workers_ai_neuron_rate_card_estimate" : "provider_usage_unreported",
    pricingSource: status === "estimated" || status === "provider_reported" ? WORKERS_AI_PRICING_SOURCE : null,
    pricingAsOf: status === "estimated" || status === "provider_reported" ? WORKERS_AI_PRICING_AS_OF : null,
    paidBillingMethodRequired: rate ? Boolean(rate.paidBillingMethodRequired) : null,
    ...values,
  });

  if (usage.providerReportedNeurons != null) {
    const totalNeurons = usage.providerReportedNeurons;
    return finish("provider_reported", {
      totalNeurons,
      estimatedCostUsd: totalNeurons * WORKERS_AI_NEURON_USD_PER_1000 / 1000,
    });
  }
  if (!rate) return finish("unpriced_model");

  const hasTokenUsage = usage.inputTokens > 0 || usage.outputTokens > 0;
  const hasUnitUsage = nonNegative(units.audioSeconds) > 0 || nonNegative(units.characters) > 0;
  if (!hasTokenUsage && !hasUnitUsage) return finish("unreported");

  let inputNeurons = 0;
  let cachedInputNeurons = 0;
  let outputNeurons = 0;
  let cacheSavingsNeurons = 0;
  if (rate.inputNeuronsPerMillion != null || rate.outputNeuronsPerMillion != null) {
    const cachedRate = rate.cachedInputNeuronsPerMillion ?? rate.inputNeuronsPerMillion ?? 0;
    const uncachedInput = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
    inputNeurons = uncachedInput * (rate.inputNeuronsPerMillion ?? 0) / 1_000_000;
    cachedInputNeurons = usage.cachedInputTokens * cachedRate / 1_000_000;
    outputNeurons = usage.outputTokens * (rate.outputNeuronsPerMillion ?? 0) / 1_000_000;
    cacheSavingsNeurons = usage.cachedInputTokens * Math.max(0, (rate.inputNeuronsPerMillion ?? 0) - cachedRate) / 1_000_000;
  }
  if (rate.audioNeuronsPerMinute != null) {
    inputNeurons += nonNegative(units.audioSeconds) * rate.audioNeuronsPerMinute / 60;
  }
  if (rate.charactersNeuronsPerThousand != null) {
    inputNeurons += nonNegative(units.characters) * rate.charactersNeuronsPerThousand / 1_000;
  }
  const totalNeurons = inputNeurons + cachedInputNeurons + outputNeurons;
  return finish("estimated", {
    inputNeurons,
    cachedInputNeurons,
    outputNeurons,
    cacheSavingsNeurons,
    totalNeurons,
    estimatedCostUsd: totalNeurons * WORKERS_AI_NEURON_USD_PER_1000 / 1000,
  });
}

export async function createWorkersAISessionAffinity(accountId: string, sessionId: string): Promise<string | null> {
  const account = String(accountId ?? "").trim();
  const session = String(sessionId ?? "").trim();
  if (!account || !session || !globalThis.crypto?.subtle) return null;
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`agentsam:workers-ai:${account}:${session}`),
  );
  const hex = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
  return `aswai_${hex.slice(0, 40)}`;
}

export async function recordWorkersAIUsage(
  db: { prepare(sql: string): { bind(...values: unknown[]): { run(): Promise<unknown> } } } | null | undefined,
  input: {
    accountId: string;
    modelId: string;
    usage?: unknown;
    providerRequestId?: string | null;
    usageKind?: string;
    eventType?: string;
    sourceClient?: string;
    conversationId?: string | null;
    sessionId?: string | null;
    sessionAffinityHash?: string | null;
    agentRunId?: string | null;
    modelCallIndex?: number | null;
    durationMs?: number | null;
    conversionTokens?: number;
    units?: WorkersAIUnits;
    status?: string;
    errorCode?: string | null;
  },
): Promise<{ recorded: boolean; estimate: WorkersAINeuronEstimate }> {
  const normalized = normalizeWorkersAIUsage(input.usage);
  // Some Workers AI adapters expose the provider request ID beside the raw
  // usage payload (for example, a response header). Prefer that explicit ID,
  // while retaining IDs embedded in the usage response as a backwards-safe
  // fallback for callers that only have the raw binding result.
  const explicitRequestId = typeof input.providerRequestId === "string" && input.providerRequestId.trim()
    ? input.providerRequestId.trim().slice(0, 180)
    : null;
  const providerRequestId = explicitRequestId || normalized.providerRequestId;
  const calculated = calculateWorkersAINeurons(input.modelId, normalized, input.units);
  const estimate = input.usageKind === "markdown_conversion"
    ? { ...calculated, status: "unreported" as const, estimatedCostUsd: 0, totalNeurons: 0, costBasis: "workers_ai_markdown_usage_unreported", pricingSource: null, pricingAsOf: null }
    : calculated;
  if (!db?.prepare || !String(input.accountId ?? "").trim()) return { recorded: false, estimate };
  try {
    await db.prepare(`
      INSERT INTO agentsam_usage_events (
        account_id, agent_run_id, conversation_id, session_id, source_client, usage_kind,
        provider, model_key, model_call_index, provider_request_id, event_type,
        input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens, total_tokens,
        cost_usd, cost_basis, duration_ms, status, error_code,
        input_neurons, cached_input_neurons, output_neurons, cache_savings_neurons, total_neurons,
        conversion_tokens, neuron_estimate_status, neuron_pricing_source, neuron_pricing_as_of,
        session_affinity_hash, requires_paid_billing_method, id
      ) VALUES (
        ?, ?, ?, ?, ?, ?, 'cloudflare', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `).bind(
      input.accountId,
      input.agentRunId || null,
      input.conversationId || null,
      input.sessionAffinityHash || input.sessionId || null,
      input.sourceClient || "local-studio",
      input.usageKind || "agent_chat",
      input.modelId,
      input.modelCallIndex ?? null,
      providerRequestId,
      input.eventType || "model",
      normalized.inputTokens,
      normalized.cachedInputTokens,
      normalized.cacheWriteTokens,
      normalized.outputTokens,
      normalized.reasoningTokens,
      normalized.totalTokens,
      estimate.estimatedCostUsd,
      estimate.costBasis,
      input.durationMs == null ? null : Math.max(0, Math.round(input.durationMs)),
      input.status || "ok",
      input.errorCode || null,
      estimate.inputNeurons,
      estimate.cachedInputNeurons,
      estimate.outputNeurons,
      estimate.cacheSavingsNeurons,
      estimate.totalNeurons,
      nonNegative(input.conversionTokens),
      estimate.status,
      estimate.pricingSource,
      estimate.pricingAsOf,
      input.sessionAffinityHash || null,
      estimate.paidBillingMethodRequired == null ? -1 : estimate.paidBillingMethodRequired ? 1 : 0,
      usageEventId(),
    ).run();
    return { recorded: true, estimate };
  } catch (error) {
    // Usage accounting must not turn a successful inference into a failed user turn.
    console.error("workers_ai_usage_event_write_failed", String((error as Error)?.message || error).slice(0, 180));
    return { recorded: false, estimate };
  }
}
