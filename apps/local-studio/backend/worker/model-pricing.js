import { getModelRecord, publishedPricingForModel } from '@inneranimalmedia/agentsam-sdk/models';

// agentsam_model_pricing and agentsam_model_catalog decide what a model costs and
// how large it is. The SDK's published reference is used only for a model neither has.
const TABLE_PROVIDER = { gemini: 'google', grok: 'xai' };
const RATE_COLUMNS = `provider,model_key,input_rate_per_mtok,output_rate_per_mtok,cache_read_rate_per_mtok,
  cache_write_5m_rate_per_mtok,fast_mode_input_rate_per_mtok,long_ctx_threshold_tokens,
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

function rowPricing(row) {
  const input = Number(row.input_rate_per_mtok), output = Number(row.output_rate_per_mtok);
  if (!(input > 0) || !(output > 0)) return null;
  const threshold = Number(row.long_ctx_threshold_tokens);
  const longInput = ratio(row.long_ctx_input_rate_per_mtok, input);
  return {
    currency: 'USD', unit: 'per_million_tokens', input, output,
    // Zero means no cached rate is listed, so those tokens cost the full input rate.
    cached_input: Number(row.cache_read_rate_per_mtok) || input,
    cache_write: Number(row.cache_write_5m_rate_per_mtok) || 0,
    thresholds: threshold > 0 ? [{ input_tokens_gt: threshold, multipliers: {
      input: longInput, cached_input: longInput, cache_write: longInput, output: ratio(row.long_ctx_output_rate_per_mtok, output) } }] : [],
    service_tier_multipliers: row.provider === 'openai'
      ? { default: 1, fast: ratio(row.fast_mode_input_rate_per_mtok, input) === 1 ? 2 : ratio(row.fast_mode_input_rate_per_mtok, input), flex: 0.5, batch: 0.5 }
      : { default: 1 },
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
export async function loadModelFacts(db, modelKey) {
  const { provider, id, undated } = modelIdentity(modelKey);
  if (!id) return null;
  const match = `model_key IN (?1,?2) AND (?3='' OR provider=?3) AND is_active=1`;
  const row = await rowOrAbsent(db, `SELECT ${RATE_COLUMNS} FROM agentsam_model_pricing
    WHERE ${match} AND pricing_kind='standard' AND currency='USD'
      AND datetime(effective_from)<=datetime('now') AND (effective_to IS NULL OR datetime(effective_to)>datetime('now'))
    ORDER BY model_key=?1 DESC, datetime(effective_from) DESC LIMIT 1`, [id, undated, provider]);
  const reference = getModelRecord(String(modelKey).trim());
  const pricing = (row && rowPricing(row)) || reference?.pricing || publishedPricingForModel(modelKey);
  if (!pricing) return null;
  const size = await rowOrAbsent(db, `SELECT context_window,max_output_tokens FROM agentsam_model_catalog
    WHERE ${match} ORDER BY model_key=?1 DESC LIMIT 1`, [id, undated, provider]);
  return {
    model_key: String(modelKey).trim(), pricing,
    context_window: Number(size?.context_window) || reference?.context_window || null,
    max_output_tokens: Number(size?.max_output_tokens) || reference?.max_output_tokens || null,
  };
}
