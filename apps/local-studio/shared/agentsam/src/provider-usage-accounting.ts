/** Host-side accounting for streamed token-metered providers. Provider payloads
 * stay at the boundary; D1 owns price selection and the SDK owns cost arithmetic.
 * A pending receipt exists BEFORE dispatch; missing usage never means free.
 */
type Row = Record<string, any>;
type Db = { prepare(sql: string): { bind(...args: any[]): { first(): Promise<any>; run(): Promise<any> } } };
type Usage = { input_tokens: number; cached_input_tokens: number; cache_write_tokens: number; output_tokens: number; reasoning_tokens: number; total_tokens: number };
type Calculate = (record: any, usage: any, options: any) => { total_usd: number };

const count = (n: unknown): number | undefined =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
const rate = (n: unknown): number | undefined =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
const clean = (s: unknown) => typeof s === "string" ? s.trim().slice(0, 200) : "";
export const canonicalUsageProvider = (provider: string) => ({ gemini: "google", grok: "xai" } as Record<string, string>)[provider] || provider;

/** Streaming usage fields are cumulative snapshots, not individual token deltas. */
export function createProviderUsageCollector(provider: string) {
  let input: number | undefined, output: number | undefined, cached = 0, writes = 0, reasoning = 0;
  let providerRequestId: string | null = null, model: string | null = null, tier: string | null = null;
  return {
    observeRequestId(id: string | null) {
      providerRequestId = clean(id) || providerRequestId;
    },
    observe(frame: Row) {
      const message = frame.message;
      const usage = frame.usage ?? message?.usage ?? frame.usageMetadata;
      providerRequestId = clean(frame.id || message?.id || frame.responseId) || providerRequestId;
      model = clean(frame.model || message?.model || frame.modelVersion) || model;
      tier = clean(frame.service_tier) || tier;
      if (!usage || typeof usage !== "object") return;
      if (provider === "anthropic") {
        // Messages input_tokens excludes cached and cache-creation tokens.
        if (count(usage.input_tokens) !== undefined) {
          cached = count(usage.cache_read_input_tokens) ?? 0;
          writes = count(usage.cache_creation_input_tokens) ?? 0;
          input = (count(usage.input_tokens) ?? 0) + cached + writes;
        }
        output = count(usage.output_tokens) ?? output;
      } else if (provider === "gemini" || provider === "google") {
        input = count(usage.promptTokenCount) ?? input;
        cached = count(usage.cachedContentTokenCount) ?? cached;
        reasoning = count(usage.thoughtsTokenCount) ?? reasoning;
        // Gemini reports thoughts separately from visible candidate tokens.
        if (count(usage.candidatesTokenCount) !== undefined) output = (count(usage.candidatesTokenCount) ?? 0) + reasoning;
      } else {
        input = count(usage.prompt_tokens ?? usage.input_tokens) ?? input;
        output = count(usage.completion_tokens ?? usage.output_tokens) ?? output;
        cached = count(usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens) ?? cached;
        reasoning = count(usage.completion_tokens_details?.reasoning_tokens ?? usage.output_tokens_details?.reasoning_tokens) ?? reasoning;
      }
    },
    snapshot() {
      const usage: Usage | null = input === undefined || output === undefined || cached + writes > input || reasoning > output
        ? null : { input_tokens: input, cached_input_tokens: cached, cache_write_tokens: writes, output_tokens: output, reasoning_tokens: reasoning, total_tokens: input + output };
      return { usage, providerRequestId, model, tier };
    },
  };
}

export async function startProviderUsage(db: Db | null | undefined, input: { accountId: string | null | undefined; provider: string; modelId: string; conversationId?: string | null; runMode?: string; serviceTier?: string }) {
  if (!db?.prepare || !input.accountId) throw new Error("usage_account_authority_unavailable");
  const id = "ue_" + crypto.randomUUID().replaceAll("-", "");
  const started = Date.now();
  const provider = canonicalUsageProvider(input.provider);
  const inserted = await db.prepare(`INSERT INTO agentsam_usage_events
    (id, account_id, conversation_id, session_id, source_client, usage_kind, provider, model_key, mode,
     event_type, requested_service_tier, status, cost_basis, reason, created_at_unix)
    VALUES (?,?,?,?,'local-studio-chat','agent_chat',?,?,?,'model',?,'pending','usage_pending','provider_dispatch_pending',?)`)
    .bind(id, input.accountId, input.conversationId ?? null, input.conversationId ?? null,
      provider, input.modelId, input.runMode ?? null, input.serviceTier ?? null, Math.floor(started / 1000)).run();
  if (inserted?.success === false || inserted?.meta?.changes === 0) throw new Error("usage_receipt_not_persisted");

  let finalized: Promise<void> | null = null;
  return {
    id,
    finish(result: { usage: Usage | null; providerRequestId?: string | null; model?: string | null; tier?: string | null; status: string; errorCode?: string }, calculate: Calculate, referencePricing?: Row | null) {
      // Cancellation and the reader's error can race. One receipt, one settlement.
      if (finalized) return finalized;
      finalized = (async () => {
        const actualModel = result.model || input.modelId;
        const usage = result.usage;
        const tier = result.tier || input.serviceTier || "default";
        let cost = 0, basis = usage ? "unpriced_model" : "usage_unreported";
        let reason: string | null = usage ? "no_verified_active_pricing" : "provider_usage_not_reported";
        if (usage) {
          const row = await db.prepare(`SELECT * FROM agentsam_model_pricing WHERE provider=? AND model_key=?
            AND pricing_kind='standard' AND is_active=1 AND datetime(effective_from)<=datetime(?)
            AND (effective_to IS NULL OR datetime(effective_to)>datetime(?))
            ORDER BY datetime(effective_from) DESC LIMIT 1`)
            .bind(provider, actualModel, new Date(started).toISOString(), new Date(started).toISOString()).first();
          if (row && (!row.currency || row.currency === "USD") && row.source_url) {
            // Rate cards are authoritative when available. Legacy scalar rows
            // have no long-context cached rate; use the exact same documented
            // reference only when its threshold and base cached rate agree.
            let card: Row = {};
            try { card = JSON.parse(row.rate_card_json || "{}"); } catch { /* unpriced when required data is absent */ }
            const long = count(row.long_ctx_threshold_tokens) !== undefined && usage.input_tokens > row.long_ctx_threshold_tokens;
            const group = tier === "default" || tier === "auto" || tier === "standard" ? "standard" : tier;
            const band = card?.[group]?.[long ? "long" : "short"];
            const baseInput = rate(row.input_rate_per_mtok), baseOutput = rate(row.output_rate_per_mtok);
            const referenceThreshold = referencePricing?.thresholds?.find((t: Row) => t.input_tokens_gt === row.long_ctx_threshold_tokens);
            const cachedRate = rate(row.cache_read_rate_per_mtok);
            const longCached = cachedRate !== undefined && referencePricing?.cached_input === cachedRate
              && referencePricing?.input === baseInput && referenceThreshold
              ? cachedRate * referenceThreshold.multipliers.cached_input : undefined;
            const inputRate = rate(band?.input) ?? (group === "standard" ? rate(long ? row.long_ctx_input_rate_per_mtok : baseInput) : undefined);
            const outputRate = rate(band?.output) ?? (group === "standard" ? rate(long ? row.long_ctx_output_rate_per_mtok : baseOutput) : undefined);
            const cacheRate = rate(band?.cached_input) ?? (group === "standard" ? (long ? longCached : cachedRate) : undefined);
            const writeRate = rate(band?.cache_write_5m ?? band?.cache_write_30m) ?? (group === "standard" && !long ? rate(row.cache_write_5m_rate_per_mtok) : undefined);
            if (inputRate !== undefined && outputRate !== undefined && (!usage.cached_input_tokens || cacheRate !== undefined) && (!usage.cache_write_tokens || writeRate !== undefined)) {
              const priced = calculate({ model_key: actualModel, provider_model_id: actualModel, pricing: {
                input: inputRate, output: outputRate, cached_input: cacheRate ?? inputRate, cache_write: writeRate ?? 0,
                service_tier_multipliers: { default: 1 }, source: row.source_url, as_of: row.source_verified_at || row.effective_from,
              } }, { ...usage, estimate_kind: "provider" }, { serviceTier: "default" }).total_usd;
              if (Number.isFinite(priced) && priced >= 0) {
                cost = priced;
                basis = result.status === "ok" ? "api_metered" : "api_metered_partial";
                reason = result.status === "ok" ? null : "provider_stream_incomplete";
              }
            }
          }
        }
        const u = usage ?? { input_tokens: 0, cached_input_tokens: 0, cache_write_tokens: 0, output_tokens: 0, reasoning_tokens: 0, total_tokens: 0 };
        const updated = await db.prepare(`UPDATE agentsam_usage_events SET model_key=?, provider_request_id=?, actual_service_tier=?,
          input_tokens=?, cached_input_tokens=?, cache_write_tokens=?, output_tokens=?, reasoning_tokens=?, total_tokens=?,
          cost_usd=?, cost_basis=?, status=?, error_code=?, reason=?, duration_ms=? WHERE id=? AND account_id=?`)
          .bind(actualModel, result.providerRequestId ?? null, result.tier ?? null, u.input_tokens, u.cached_input_tokens,
            u.cache_write_tokens, u.output_tokens, u.reasoning_tokens, u.total_tokens, cost, basis,
            result.status, result.errorCode ?? null, reason, Date.now() - started, id, input.accountId).run();
        if (updated?.success === false || updated?.meta?.changes === 0) throw new Error("usage_receipt_not_settled");
      })();
      return finalized;
    },
  };
}
