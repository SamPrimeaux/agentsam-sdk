import { TOKEN_BUCKETS, type TokenCounts } from './usage-rating.js';

/** Internal adapter boundary: only a trusted hosted usage receipt may cross it.
 * An explicit coverage set comes from the sandbox rate card, not model guesses.
 * This module has no network access or customer provisioning side effects.
 */
export type MetronomeUsageReceipt = {
  usageEventId:string;
  customerId:string;
  timestamp:string;
  billingBackend:'metronome'|'stripe'|'prepaid'|'none';
  funding:'platform_managed'|'byok'|'local'|'unknown';
  evidence:'provider_final'|'estimate'|'client_reported';
  status:'succeeded'|'failed'|'pending';
  model:string;
  provider:string;
  contextTier:string;
  serviceTier:string;
  region:string;
  tokens:TokenCounts;
};
export type MetronomeTokenEvent = {
  transaction_id:string;customer_id:string;timestamp:string;event_type:'token-billing';
  properties: {model:string;provider:string;context_tier:string;service_tier:string;region:string}&TokenCounts;
};

const safeId=(v:string)=>typeof v==='string'&&/^[a-zA-Z0-9_.:-]{1,200}$/.test(v);
export const metronomeRateKey=(r:Pick<MetronomeUsageReceipt,'model'|'provider'|'contextTier'|'serviceTier'|'region'>,bucket:string)=>
  JSON.stringify([r.model,r.provider,r.contextTier,r.serviceTier,r.region,bucket]);

export function prepareMetronomeTokenEvent(receipt:MetronomeUsageReceipt,coveredRates:ReadonlySet<string>):MetronomeTokenEvent {
  if(receipt.billingBackend!=='metronome'||receipt.funding!=='platform_managed'||
    receipt.evidence!=='provider_final'||receipt.status!=='succeeded')throw new Error('usage_not_billable_by_metronome');
  if(!safeId(receipt.usageEventId)||!safeId(receipt.customerId)||
    !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.:/-]+$/.test(receipt.model)||
    ![receipt.provider,receipt.contextTier,receipt.serviceTier,receipt.region].every(safeId))throw new Error('usage_identity_or_dimension_invalid');
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(receipt.timestamp)||!Number.isFinite(Date.parse(receipt.timestamp)))throw new Error('usage_timestamp_invalid');
  if(Object.keys(receipt.tokens).some(k=>!(TOKEN_BUCKETS as readonly string[]).includes(k)))throw new Error('unknown_token_bucket');
  if(receipt.tokens.cache_write_tokens && (receipt.tokens.cache_write_5m_tokens || receipt.tokens.cache_write_30m_tokens || receipt.tokens.cache_write_1h_tokens || receipt.tokens.cache_write_12h_tokens))throw new Error('overlapping_cache_write_buckets');
  const tokens:TokenCounts={};
  for(const bucket of TOKEN_BUCKETS) {
    const n=receipt.tokens[bucket]??0;
    if(!Number.isSafeInteger(n)||n<0)throw new Error('invalid_token_count:'+bucket);
    if(!n)continue;
    if(!coveredRates.has(metronomeRateKey(receipt,bucket)))throw new Error('unmatched_rate:'+bucket);
    tokens[bucket]=n;
  }
  if(!Object.keys(tokens).length)throw new Error('empty_billable_usage');
  return {transaction_id:receipt.usageEventId,customer_id:receipt.customerId,timestamp:receipt.timestamp,event_type:'token-billing',
    properties:{model:receipt.model,provider:receipt.provider,context_tier:receipt.contextTier,service_tier:receipt.serviceTier,region:receipt.region,...tokens}};
}
/** A bare array of 1-100 events according to Metronome's ingestion contract.
 * Stable event IDs must be persisted before delivery; callers should retain the
 * returned payload unchanged on retry. This is dry-run preparation, not ingestion.
 */
export function prepareMetronomeBatch(receipts:readonly MetronomeUsageReceipt[],coveredRates:ReadonlySet<string>):MetronomeTokenEvent[] {
  if(receipts.length<1||receipts.length>100)throw new Error('invalid_usage_batch_size');
  const events=receipts.map(r=>prepareMetronomeTokenEvent(r,coveredRates));
  if(new Set(events.map(e=>e.transaction_id)).size!==events.length)throw new Error('duplicate_usage_event');
  return events;
}
