/**
 * Exact billing arithmetic. Model rates come from the existing versioned pricing
 * authority; this module never selects a provider rate or invents missing values.
 * An atom is 10^-19 USD, enough for nine rate decimals per million tokens and
 * basis-point markup without loss. Convert only aggregate amounts, carrying the
 * remainder at the billing sink. Monetary JSON fields are decimal strings.
 */
export const USAGE_ATOMS_PER_USD = 10n ** 19n;
export const USAGE_ATOMS_PER_NANO_USD = 10n ** 10n;
export const USAGE_ATOMS_PER_CENT = 10n ** 17n;

export const TOKEN_BUCKETS = [
  'input_tokens','cached_input_tokens','output_tokens','cache_write_tokens',
  'cache_write_5m_tokens','cache_write_30m_tokens','cache_write_1h_tokens','cache_write_12h_tokens',
] as const;
export type TokenBucket = typeof TOKEN_BUCKETS[number];
export type TokenCounts = Partial<Record<TokenBucket, number>>;
export type TokenRates = Partial<Record<TokenBucket, string>>;

function count(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('invalid_token_count:'+name);
  return value;
}
function rate(value: unknown, name: string): bigint {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,9})?$/.test(value)) throw new Error('missing_or_invalid_rate:'+name);
  const [whole='0', fraction=''] = value.split('.');
  return BigInt(whole)*1_000_000_000n+BigInt(fraction.padEnd(9,'0'));
}
export function rateTokenUsage(tokens:TokenCounts,rates:TokenRates,markupBasisPoints:number) {
  if (!Number.isSafeInteger(markupBasisPoints) || markupBasisPoints<0 || markupBasisPoints>100_000) throw new Error('invalid_markup');
  if (Object.keys(tokens).some(k=>!(TOKEN_BUCKETS as readonly string[]).includes(k))) throw new Error('unknown_token_bucket');
  if (tokens.cache_write_tokens && (tokens.cache_write_5m_tokens || tokens.cache_write_30m_tokens || tokens.cache_write_1h_tokens || tokens.cache_write_12h_tokens)) throw new Error('overlapping_cache_write_buckets');
  let priced=0n;
  for (const key of TOKEN_BUCKETS) {
    const n=count(tokens[key]??0,key);
    if(n) priced += BigInt(n) * rate(rates[key],key);
  }
  return {providerCostAtoms:(priced*10_000n).toString(),retailAtoms:(priced*(10_000n+BigInt(markupBasisPoints))).toString()};
}
export function aggregateUsageAtoms(amounts:readonly string[],remainder:string,unit:bigint) {
  if(unit<=0n)throw new Error('invalid_billing_unit');
  const parse=(value:string)=>{if(!/^\d+$/.test(value))throw new Error('invalid_usage_amount');return BigInt(value);};
  let total=parse(remainder);
  if(total>=unit)throw new Error('invalid_billing_remainder');
  for(const amount of amounts)total+=parse(amount);
  return {units:(total/unit).toString(),remainder:(total%unit).toString()};
}

type EvidenceObject = Record<string, any>;
export type TokenEvidence =
  | { format:'openai-responses'|'openai-chat'; usage:EvidenceObject; cacheWriteTtl?:'30m'|'12h' }
  | { format:'anthropic-messages'; usage:EvidenceObject; cacheWriteTtl?:'5m'|'1h' }
  | { format:'gemini-generate-content'; usage:EvidenceObject; textOnly:true; toolUse:false };

const optionalCount = (v:unknown,key:string) => v==null?0:count(v,key);
function subtract(total:number,...parts:number[]) {
  const result=total-parts.reduce((a,b)=>a+b,0);
  if(result<0)throw new Error('inconsistent_token_counters');
  return result;
}
/** Map provider final counters into mutually exclusive billable categories.
 * Reasoning tokens are included in output for OpenAI; Gemini reports them
 * separately. No source counter is estimated from partial streaming output.
 */
export function normalizeFinalTokenUsage(e:TokenEvidence):TokenCounts {
  const u=e.usage;
  if(!u||typeof u!=='object')throw new Error('usage_missing');
  if(e.format==='openai-responses'||e.format==='openai-chat') {
    const chat=e.format==='openai-chat';
    const detail=chat?u.prompt_tokens_details:u.input_tokens_details;
    const total=count(chat?u.prompt_tokens:u.input_tokens,'input');
    const cached=optionalCount(detail?.cached_tokens,'cached');
    const writes=optionalCount(detail?.cache_write_tokens,'cache_write');
    if(writes&&!e.cacheWriteTtl)throw new Error('cache_write_duration_unknown');
    return {input_tokens:subtract(total,cached,writes),cached_input_tokens:cached,
      output_tokens:count(chat?u.completion_tokens:u.output_tokens,'output'),
      ...(writes?{[`cache_write_${e.cacheWriteTtl}_tokens`]:writes}:{})};
  }
  if(e.format==='anthropic-messages') {
    const total=optionalCount(u.cache_creation_input_tokens,'cache_creation');
    const creation=u.cache_creation;
    let writes:TokenCounts={};
    if(creation!=null) {
      const short=optionalCount(creation.ephemeral_5m_input_tokens,'write_5m');
      const long=optionalCount(creation.ephemeral_1h_input_tokens,'write_1h');
      if(u.cache_creation_input_tokens!=null&&short+long!==total)throw new Error('inconsistent_cache_creation');
      writes={cache_write_5m_tokens:short,cache_write_1h_tokens:long};
    } else if(total) {
      if(!e.cacheWriteTtl)throw new Error('cache_write_duration_unknown');
      writes={[`cache_write_${e.cacheWriteTtl}_tokens`]:total};
    }
    return {input_tokens:count(u.input_tokens,'input'),cached_input_tokens:optionalCount(u.cache_read_input_tokens,'cache_read'),
      output_tokens:count(u.output_tokens,'output'),...writes};
  }
  if(e.format==='gemini-generate-content'&&e.textOnly&&e.toolUse===false) {
    const cached=optionalCount(u.cachedContentTokenCount,'cache_read');
    const output=optionalCount(u.candidatesTokenCount,'output')+optionalCount(u.thoughtsTokenCount,'thinking');
    return {input_tokens:subtract(count(u.promptTokenCount,'input'),cached),cached_input_tokens:cached,output_tokens:count(output,'output')};
  }
  throw new Error('unsupported_usage_format');
}
