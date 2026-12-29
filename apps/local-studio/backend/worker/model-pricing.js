import { getModelRecord, publishedPricingForModel } from '@inneranimalmedia/agentsam-sdk/models';

// agentsam_model_pricing and agentsam_model_catalog decide what a model costs and
// how large it is. The SDK's published reference is used only for a model neither has.
const TABLE_PROVIDER = { gemini: 'google', google_gemini: 'google', grok: 'xai' };
const providerAliases = provider => provider === 'google' ? ['google','google_gemini','gemini']
  : provider === 'xai' ? ['xai','grok','xai'] : [provider,provider,provider];
const RATE_COLUMNS = `provider,model_key,input_rate_per_mtok,output_rate_per_mtok,cache_read_rate_per_mtok,
  cache_write_5m_rate_per_mtok,fast_mode_input_rate_per_mtok,fast_mode_output_rate_per_mtok,
  batch_input_rate_per_mtok,batch_output_rate_per_mtok,rate_card_json,long_ctx_threshold_tokens,
  long_ctx_input_rate_per_mtok,long_ctx_output_rate_per_mtok,source_url,COALESCE(source_verified_at,effective_from) AS as_of`;

/** `provider:id` or a bare id, with a dated snapshot also matching its undated model. */
function modelIdentity(modelKey) {
  const key = String(modelKey || '').trim();
  const separator = key.indexOf(':');
  const named = separator > 0 && !key.startsWith('@');
  const provider = named ? key.slice(0, separator).toLowerCase() : '';
  const id = named ? key.slice(separator + 1) : key;
  return { provider: TABLE_PROVIDER[provider] || provider, id, undated: id.replace(/-20\d{2}-?\d{2}-?\d{2}$/, '') };
}

const ratio = (long, short) => Number(long) > 0 && Number(short) > 0 ? Number(long) / Number(short) : 1;

function rowPricing(row, reference) {
  const input = Number(row.input_rate_per_mtok), output = Number(row.output_rate_per_mtok);
  if (!(input > 0) || !(output > 0)) return null;
  const threshold = Number(row.long_ctx_threshold_tokens);
  const longInput = ratio(row.long_ctx_input_rate_per_mtok, input);
  const tiers = { default: 1 };
  if (row.provider === 'openai') {
    if (Number(row.fast_mode_input_rate_per_mtok) > 0 && Number(row.fast_mode_output_rate_per_mtok) > 0) {
      tiers.fast = Math.max(ratio(row.fast_mode_input_rate_per_mtok, input), ratio(row.fast_mode_output_rate_per_mtok, output));
    } else if (reference?.pricing?.service_tier_multipliers?.fast) tiers.fast = reference.pricing.service_tier_multipliers.fast;
    let card = null;
    try { card = JSON.parse(row.rate_card_json || 'null'); } catch { /* never invent a discount */ }
    if (Number(row.batch_input_rate_per_mtok) > 0 && Number(row.batch_output_rate_per_mtok) > 0) {
      tiers.batch = Math.max(ratio(row.batch_input_rate_per_mtok, input), ratio(row.batch_output_rate_per_mtok, output));
    } else if (reference?.pricing?.service_tier_multipliers?.batch) tiers.batch = reference.pricing.service_tier_multipliers.batch;
    if (reference?.pricing?.service_tier_multipliers?.flex && card?.flex !== null) tiers.flex = reference.pricing.service_tier_multipliers.flex;
  }
  return {
    currency: 'USD', unit: 'per_million_tokens', input, output,
    // Zero means no cached rate is listed, so those tokens cost the full input rate.
    cached_input: Number(row.cache_read_rate_per_mtok) || input,
    cache_write: Number(row.cache_write_5m_rate_per_mtok) || 0,
    thresholds: threshold > 0 ? [{ input_tokens_gt: threshold, multipliers: {
      input: longInput, cached_input: longInput, cache_write: longInput, output: ratio(row.long_ctx_output_rate_per_mtok, output) } }] : [],
    service_tier_multipliers: tiers,
    source: row.source_url || 'agentsam_model_pricing', as_of: String(row.as_of || '').slice(0, 10),
  };
}

// A self-hosted install may not carry the pricing or catalog tables; that is the same
// as having no row. Any other database failure must surface, never price from a guess.
async function rowOrAbsent(db, sql, params) {
  try { return await db.prepare(sql).bind(...params).first(); }
  catch (error) {
    if (/no such table/i.test(String(error?.message))) return null;
    throw error;
  }
}

/** Price and size of one model as this server knows them, or null when it has no price. */
export async function loadModelFacts(db, modelKey, { asOf = new Date() } = {}) {
  const { provider, id, undated } = modelIdentity(modelKey);
  if (!id) return null;
  const aliases = providerAliases(provider);
  const match = `model_key IN (?1,?2) AND (?3='' OR provider IN (?3,?4,?5)) AND is_active=1`;
  const date = new Date(asOf).toISOString();
  const row = await rowOrAbsent(db, `SELECT ${RATE_COLUMNS} FROM agentsam_model_pricing
    WHERE ${match} AND pricing_kind='standard' AND currency='USD'
      AND (billing_unit IS NULL OR billing_unit IN ('per_1m_tokens','per_million_tokens'))
      AND datetime(effective_from)<=datetime(?6) AND (effective_to IS NULL OR datetime(effective_to)>datetime(?6))
    ORDER BY model_key=?1 DESC, datetime(effective_from) DESC LIMIT 1`, [id, undated, ...aliases, date]);
  const reference = getModelRecord(String(modelKey).trim());
  // A malformed authoritative row must fail closed, not silently become a cheaper SDK estimate.
  const pricing = row ? rowPricing(row, reference) : reference?.pricing || publishedPricingForModel(modelKey, { asOf });
  const size = await rowOrAbsent(db, `SELECT context_window,max_output_tokens FROM agentsam_model_catalog
    WHERE ${match} ORDER BY model_key=?1 DESC LIMIT 1`, [id, undated, ...aliases]);
  if (!pricing && !size && !reference) return null;
  return {
    model_key: String(modelKey).trim(), pricing,
    context_window: Number(size?.context_window) || reference?.context_window || null,
    max_output_tokens: Number(size?.max_output_tokens) || reference?.max_output_tokens || null,
  };
}
