import { getModelRecord } from '../models/catalog.js';
import { resolveProviderPricing } from '../models/provider-pricing.js';
import { providerReference } from '../../protocol/models/discovery.mjs';

// A spend limit is an admission constraint, not a warning or an approval.
// The provider supplies an input token count; the request supplies a hard
// output maximum. Always reserve the most expensive applicable billing rate.
export function spendLimit(value, name) {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`invalid_spend_limit:${name}`);
  return value;
}

export function normalizeSpendPolicy(policy) {
  if (!policy || !Object.hasOwn(policy, 'max_cost_per_call_usd') || !Object.hasOwn(policy, 'max_cost_per_session_usd')) throw new Error('spend_policy_unavailable');
  return {
    maxCall: spendLimit(policy.max_cost_per_call_usd, 'call'),
    maxSession: spendLimit(policy.max_cost_per_session_usd, 'session'),
  };
}

export function hasSpendLimit(policy) { return policy.maxCall !== null || policy.maxSession !== null; }

// Spend refusals reach the user verbatim, so the message is plain English and
// the machine code rides on `error.code` for programmatic handling.
export function spendError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// Round reservations UP in integer nano-dollars; compare to caps rounded DOWN.
export const costUnits = usd => {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0 || !Number.isSafeInteger(Math.ceil(usd * 1e9))) throw new Error('spend_cost_unverifiable');
  return Math.ceil(usd * 1e9);
};
export const capUnits = usd => usd === null ? Infinity : Math.floor(usd * 1e9);

function boundCost(pricing, inputTokens, maxOutputTokens) {
  const tiers = Object.values(pricing.service_tier_multipliers || {});
  if (!tiers.length || tiers.some(n => !Number.isFinite(n) || n <= 0)) throw new Error('spend_pricing_unavailable');
  // Even if the service tier changes or the request crosses a pricing
  // threshold, reserve enough for the highest published applicable price.
  const rate = key => {
    const base = pricing[key];
    const multipliers = (pricing.thresholds || []).filter(t => inputTokens > t.input_tokens_gt).map(t => t.multipliers?.[key] ?? 1);
    if (!Number.isFinite(base) || base < 0 || multipliers.some(n => !Number.isFinite(n) || n <= 0)) throw new Error('spend_pricing_unavailable');
    return base * Math.max(1, ...multipliers) * Math.max(...tiers);
  };
  return (inputTokens * Math.max(rate('input'), rate('cached_input'), rate('cache_write')) + maxOutputTokens * rate('output')) / 1e6;
}

export function responseCostBound(record, inputTokens, maxOutputTokens) {
  const pricing = record?.pricing;
  if (record?.provider !== 'openai' || !pricing || !Number.isSafeInteger(inputTokens) || inputTokens < 0 || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0 || !Number.isSafeInteger(record.context_window) || inputTokens > record.context_window || maxOutputTokens > record.max_output_tokens) throw new Error('spend_cost_bound_unavailable');
  return boundCost(pricing, inputTokens, maxOutputTokens);
}

// Upper bound for a provider with no input-token counting endpoint. A request
// cannot consume more input than the model's context window (larger requests are
// rejected, not billed), and the request's explicit output maximum caps what the
// provider generates. `pricing` is a verified published rate card; with no
// pricing, no context window or no output maximum there is no bound and the
// caller must decline capped inference.
export function contextWindowCostBound(record, pricing, maxOutputTokens) {
  if (!pricing || !Number.isSafeInteger(record?.context_window) || record.context_window <= 0 || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0 || maxOutputTokens > record.context_window) throw spendError('spend_cost_bound_unavailable', 'AgentSam cannot verify an upper-bound cost for this model yet, so the capped call was not sent.');
  return boundCost(pricing, record.context_window, maxOutputTokens);
}

// Hosted ACP independently rebuilds the bound. Only OpenAI's dedicated
// counted-input adapter uses responseCostBound. Other supported providers use
// the documented context reference shared with credential-scoped discovery;
// an untrusted client cannot reserve less by submitting a smaller input count.
export function hostedModelSpendBound(input = {}) {
  const modelKey = typeof input.model_key === 'string' ? input.model_key : '';
  const canonical = getModelRecord(modelKey);
  if (canonical?.provider === 'openai') {
    return { record: canonical, inputTokens: input.input_tokens, maxOutputTokens: input.max_output_tokens,
      bound: 'counted_input', usd: responseCostBound(canonical, input.input_tokens, input.max_output_tokens) };
  }
  const separator = modelKey.indexOf(':');
  const provider = modelKey.slice(0, separator);
  const id = modelKey.slice(separator + 1);
  const reference = separator > 0 ? providerReference(provider, id) : null;
  const pricing = resolveProviderPricing(reference);
  if (!reference || !pricing || input.bound !== 'context_window'
      || !Number.isSafeInteger(input.input_tokens) || input.input_tokens <= 0
      || !Number.isSafeInteger(input.max_output_tokens) || input.max_output_tokens <= 0
      || input.max_output_tokens > (reference.max_output_tokens ?? reference.context_window)) {
    throw new Error('spend_cost_bound_unavailable');
  }
  // Accept a greater declared context only as a more conservative bound, never
  // as a capability claim; smaller declarations cannot reduce admission cost.
  const inputTokens = Math.max(reference.context_window, input.input_tokens);
  const record = { ...reference, pricing };
  return { record, inputTokens, maxOutputTokens: input.max_output_tokens, bound: 'context_window',
    usd: contextWindowCostBound({ ...record, context_window: inputTokens }, pricing, input.max_output_tokens) };
}

export function createSpendController({ loadPolicy, reserve, settle, record = null }) {
  return Object.freeze({
    async policy() { return normalizeSpendPolicy(await loadPolicy()); },
    async admit(policy, usd, request) {
      const units = costUnits(usd);
      if (units > capUnits(policy.maxCall)) throw spendError('spend_call_limit_exceeded', 'This call could cost more than your per-call spend limit, so it was not sent. Raise the limit in Settings to run it.');
      return reserve(units, capUnits(policy.maxSession), request);
    },
    // Exact observed usage for a reservation. Telemetry only: it never changes the ledger or masks a
    // provider call that already happened, so a recording failure is reported, not thrown.
    async observe(reservation, observed) {
      if (typeof record !== 'function' || !reservation) return { recorded: false, reason: 'not_supported' };
      try { return { recorded: true, receipt: await record(reservation, observed) }; }
      catch (error) { return { recorded: false, reason: String(error?.message || error) }; }
    },
    async reconcile(reservation, actualUsd) {
      if (!Number.isFinite(actualUsd) || actualUsd < 0) return; // ambiguous billing: retain the reservation
      const units = costUnits(actualUsd);
      await settle(reservation, units);
      if (units > reservation.units) throw spendError('spend_provider_bound_exceeded', 'The provider charged more than the reserved upper bound for this call. The reservation was kept; check your spend limit before retrying.');
    },
  });
}
