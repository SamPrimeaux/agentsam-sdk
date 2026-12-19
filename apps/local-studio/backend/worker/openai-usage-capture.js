// Turns an OpenAI `response.completed` webhook into a priced agentsam_usage_events row,
// so provider-side work shows up in the same analytics as in-app model calls.
// Never throws; every outcome is reported back for the webhook ledger.

const clean = value => (value == null ? "" : String(value).trim());
const num = value => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);

export function priceOpenAIUsage(pricing, usage) {
  const input = num(usage.input_tokens);
  const cached = Math.min(num(usage.input_tokens_details?.cached_tokens), input);
  const output = num(usage.output_tokens);
  const long = pricing.long_ctx_threshold_tokens && input > Number(pricing.long_ctx_threshold_tokens);
  const inRate = long && pricing.long_ctx_input_rate_per_mtok != null ? Number(pricing.long_ctx_input_rate_per_mtok) : Number(pricing.input_rate_per_mtok);
  const outRate = long && pricing.long_ctx_output_rate_per_mtok != null ? Number(pricing.long_ctx_output_rate_per_mtok) : Number(pricing.output_rate_per_mtok);
  const cacheRate = pricing.cache_read_rate_per_mtok != null ? Number(pricing.cache_read_rate_per_mtok) : inRate;
  return ((input - cached) * inRate + cached * cacheRate + output * outRate) / 1_000_000;
}

async function findPricing(db, model) {
  // Exact model first, then the longest registered key that prefixes a dated snapshot id.
  return db.prepare(`SELECT * FROM agentsam_model_pricing
    WHERE provider='openai' AND is_active=1 AND pricing_kind='standard' AND (model_key=?1 OR ?1 LIKE model_key || '-%')
    ORDER BY length(model_key) DESC, effective_from DESC LIMIT 1`).bind(model).first();
}

export async function captureOpenAIUsage(env, { accountId, responseId, ledgerId = null, fetchImpl = fetch }) {
  try {
    const id = clean(responseId);
    if (!env?.DB || !clean(accountId) || !/^resp_[A-Za-z0-9_-]{8,200}$/.test(id)) return { captured: false, reason: "no_response_id" };
    const existing = await env.DB.prepare("SELECT id FROM agentsam_usage_events WHERE account_id=? AND provider='openai' AND provider_request_id=? LIMIT 1")
      .bind(accountId, id).first();
    if (existing) return { captured: false, reason: "already_recorded", usage_event_id: existing.id };
    if (!clean(env.OPENAI_API_KEY)) return { captured: false, reason: "openai_api_key_unbound" };

    const res = await fetchImpl("https://api.openai.com/v1/responses/" + encodeURIComponent(id), {
      headers: { authorization: "Bearer " + env.OPENAI_API_KEY },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { captured: false, reason: "openai_fetch_http_" + res.status };
    const body = await res.json();
    const model = clean(body.model);
    const usage = body.usage;
    if (!model || !usage) return { captured: false, reason: "response_has_no_usage" };

    const pricing = await findPricing(env.DB, model);
    const cost = pricing ? priceOpenAIUsage(pricing, usage) : 0;
    const eventId = "ue_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    await env.DB.prepare(`INSERT INTO agentsam_usage_events
      (id,account_id,source_client,usage_kind,provider,model_key,provider_request_id,actual_service_tier,event_type,
       input_tokens,cached_input_tokens,output_tokens,reasoning_tokens,total_tokens,cost_usd,cost_basis,status,reason,ref_table,ref_id,created_at_unix)
      VALUES(?,?,'openai-webhook','api_response','openai',?,?,?,'model',?,?,?,?,?,?,?,'ok',?,?,?,?)`)
      .bind(eventId, accountId, pricing ? pricing.model_key : model, id, clean(body.service_tier) || null,
        num(usage.input_tokens), num(usage.input_tokens_details?.cached_tokens), num(usage.output_tokens),
        num(usage.output_tokens_details?.reasoning_tokens), num(usage.total_tokens) || num(usage.input_tokens) + num(usage.output_tokens),
        cost, pricing ? "api_metered" : "unpriced_model", pricing ? null : "no_active_pricing_for_" + model.slice(0, 80),
        ledgerId ? "agentsam_webhook_events" : null, clean(ledgerId) || null,
        Number(body.completed_at || body.created_at) || Math.floor(Date.now() / 1000)).run();
    return { captured: true, usage_event_id: eventId, model, cost_usd: cost, priced: Boolean(pricing) };
  } catch (error) {
    return { captured: false, reason: "capture_failed:" + clean(error?.message).replace(/[^A-Za-z0-9_ :.-]/g, "").slice(0, 80) };
  }
}
