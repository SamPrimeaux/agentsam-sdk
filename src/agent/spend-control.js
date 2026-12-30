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
  const published = Object.values(pricing.published_tiers || {}).map(t =>
    typeof t === 'number' ? t : Math.max(t?.multiplier ?? 0, t?.thereafter ?? 0));
  const tiers = [...Object.values(pricing.service_tier_multipliers || {}), ...published];
  if (!tiers.length || tiers.some(n => !Number.isFinite(n) || n <= 0)) throw new Error('spend_pricing_unavailable');
  // Even if the service tier changes or the request crosses a pricing
  // threshold, reserve enough for the highest published applicable price.
  const rate = key => {
    const base = pricing[key];
    const multipliers = (pricing.thresholds || []).filter(t => inputTokens > t.input_tokens_gt).map(t => t.multipliers?.[key] ?? 1);
    if (!Number.isFinite(base) || base < 0 || multipliers.some(n => !Number.isFinite(n) || n <= 0)) throw new Error('spend_pricing_unavailable');
    return base * Math.max(1, ...multipliers) * Math.max(...tiers);
  };
  return (inputTokens * Math.max(rate('input'), rate('cached_input'), Math.max(rate('cache_write'), (pricing.cache_write_12h ?? 0) * Math.max(...tiers))) + maxOutputTokens * rate('output')) / 1e6;
}

/** Upper bound for a known input size. The input and output maximums are independent. */
export function tokenCostBound(pricing, inputTokens, maxOutputTokens) {
  if (!pricing || !Number.isSafeInteger(inputTokens) || inputTokens <= 0 || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0) throw spendError('spend_cost_bound_unavailable', 'AgentSam cannot verify an upper-bound cost for this model yet, so the capped call was not sent.');
  return boundCost(pricing, inputTokens, maxOutputTokens);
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

export function createSpendController({ loadPolicy, loadModel = null, reserve, settle, record = null }) {
  return Object.freeze({
    async policy() { return normalizeSpendPolicy(await loadPolicy()); },
    // The account's server is the authority for prices and limits it knows; the
    // record's own values stand in only where it has none.
    async priced(modelRecord) {
      const known = typeof loadModel === 'function' ? await loadModel(modelRecord) : null;
      if (!known?.pricing) return modelRecord;
      return Object.freeze({ ...modelRecord, pricing: known.pricing,
        context_window: modelRecord.context_window || known.context_window || null,
        max_output_tokens: modelRecord.max_output_tokens || known.max_output_tokens || null });
    },
    async admit(policy, usd, request) {
      const units = costUnits(usd);
      if (units > capUnits(policy.maxCall)) throw spendError('spend_call_limit_exceeded', 'This call could cost more than your per-call spend limit, so it was not sent. Raise the limit in Settings > Agents > Policy to run it.');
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
