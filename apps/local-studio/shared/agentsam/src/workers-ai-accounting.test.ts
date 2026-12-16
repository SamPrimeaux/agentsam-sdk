import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  calculateWorkersAINeurons,
  createWorkersAISessionAffinity,
  normalizeWorkersAIUsage,
  recordWorkersAIUsage,
  WORKERS_AI_DAILY_FREE_NEURONS,
  WORKERS_AI_MODEL_RATES,
  WORKERS_AI_NEURON_USD_PER_1000,
  WORKERS_AI_PRICING_AS_OF,
} from "./workers-ai-accounting.ts";

describe("Workers AI usage normalization", () => {
  it("captures cached input, cache writes, output and provider request ID", () => {
    const usage = normalizeWorkersAIUsage({
      id: "req_123",
      usage: {
        prompt_tokens: 1000,
        prompt_tokens_details: { cached_tokens: 300, cache_creation_input_tokens: 25 },
        completion_tokens: 250,
        completion_tokens_details: { reasoning_tokens: 40 },
        total_tokens: 1250,
      },
    });
    assert.deepEqual(usage, {
      inputTokens: 1000,
      cachedInputTokens: 300,
      cacheWriteTokens: 25,
      outputTokens: 250,
      reasoningTokens: 40,
      totalTokens: 1250,
      providerRequestId: "req_123",
      providerReportedNeurons: null,
    });
  });

  it("uses the published cached-token rate when the model has one", () => {
    const estimate = calculateWorkersAINeurons("@cf/moonshotai/kimi-k2.7-code", {
      inputTokens: 1_000_000,
      cachedInputTokens: 100_000,
      outputTokens: 100_000,
    });
    assert.equal(estimate.status, "estimated");
    assert.equal(estimate.paidBillingMethodRequired, true);
    assert.equal(estimate.inputNeurons, 77_727.6);
    assert.equal(estimate.cachedInputNeurons, 1_727.3);
    assert.equal(estimate.outputNeurons, 36_363.6);
    assert.equal(estimate.cacheSavingsNeurons, 6_909.1);
    assert.equal(estimate.totalNeurons, 115_818.5);
    assert.ok(Math.abs(estimate.estimatedCostUsd - 1.2740035) < 1e-10);
  });

  it("does not invent a cache discount for models without a published cached rate", () => {
    const estimate = calculateWorkersAINeurons("@cf/openai/gpt-oss-120b", {
      inputTokens: 1000,
      cachedInputTokens: 500,
      outputTokens: 100,
    });
    assert.equal(estimate.status, "estimated");
    assert.equal(estimate.cacheSavingsNeurons, 0);
    assert.equal(estimate.cachedInputNeurons, 500 * 31_818 / 1_000_000);
  });

  it("uses audio-minute and character units for voice models", () => {
    const whisper = calculateWorkersAINeurons("@cf/openai/whisper-large-v3-turbo", {}, { audioSeconds: 120 });
    const aura = calculateWorkersAINeurons("@cf/deepgram/aura-1", {}, { characters: 1000 });
    assert.equal(whisper.totalNeurons, 93.26);
    assert.equal(aura.totalNeurons, 1363.64);
  });

  it("keeps unreported and unpriced usage distinct from zero-cost usage", () => {
    assert.equal(calculateWorkersAINeurons("@cloudflare/to-markdown", {}).status, "unpriced_model");
    assert.equal(calculateWorkersAINeurons("@cf/openai/whisper-large-v3-turbo", {}).status, "unreported");
  });

  it("does not classify an unknown model as a standard billing gate", () => {
    const estimate = calculateWorkersAINeurons("@cf/unlisted/model", {});
    assert.equal(estimate.status, "unpriced_model");
    assert.equal(estimate.paidBillingMethodRequired, null);
  });

  it("prefers provider-reported neurons when available", () => {
    const estimate = calculateWorkersAINeurons("@cf/moonshotai/kimi-k2.7-code", {
      inputTokens: 100,
      outputTokens: 50,
      providerReportedNeurons: 42.5,
    });
    assert.equal(estimate.status, "provider_reported");
    assert.equal(estimate.totalNeurons, 42.5);
    assert.equal(estimate.estimatedCostUsd, 42.5 * WORKERS_AI_NEURON_USD_PER_1000 / 1000);
  });

  it("creates a stable, account-scoped affinity value", async () => {
    const first = await createWorkersAISessionAffinity("acct_a", "chat_123");
    const repeat = await createWorkersAISessionAffinity("acct_a", "chat_123");
    const otherAccount = await createWorkersAISessionAffinity("acct_b", "chat_123");
    assert.equal(first, repeat);
    assert.notEqual(first, otherAccount);
    assert.match(first || "", /^aswai_[a-f0-9]{40}$/);
  });

  it("records the estimate and cache evidence without storing prompts", async () => {
    let sql = "";
    let values: unknown[] = [];
    const db = {
      prepare(statement: string) {
        sql = statement;
        return { bind(...args: unknown[]) { values = args; return { async run() { return { success: true }; } }; } };
      },
    };
    const result = await recordWorkersAIUsage(db, {
      accountId: "acct_1",
      modelId: "@cf/moonshotai/kimi-k2.7-code",
      usage: { usage: { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 500 }, completion_tokens: 100 } },
      sessionAffinityHash: "aswai_hash",
      sourceClient: "local-studio-chat",
    });
    assert.equal(result.recorded, true);
    assert.match(sql, /agentsam_usage_events/);
    assert.match(sql, /session_affinity_hash/);
    assert.equal(values.includes("aswai_hash"), true);
    assert.match(String(values[values.length - 1]), /^wai_[a-f0-9]+$/);
    assert.equal(values.length, 33);
    assert.equal(values[31], 1);
    assert.equal(values.some(value => typeof value === "string" && value.includes("prompt")), false);
  });

  it("persists unknown billing-gate state without claiming the model is standard", async () => {
    let values: unknown[] = [];
    const db = { prepare() { return { bind(...args: unknown[]) { values = args; return { async run() { return { success: true }; } }; } }; } };
    const result = await recordWorkersAIUsage(db, { accountId: "acct_1", modelId: "@cf/unlisted/model" });
    assert.equal(result.estimate.paidBillingMethodRequired, null);
    assert.equal(values[31], -1);
  });

  it("persists an explicit provider request ID and falls back to the raw usage ID", async () => {
    let values: unknown[] = [];
    const db = { prepare() { return { bind(...args: unknown[]) { values = args; return { async run() { return { success: true }; } }; } }; } };

    await recordWorkersAIUsage(db, {
      accountId: "acct_1",
      modelId: "@cf/qwen/qwen2.5-coder-32b-instruct",
      usage: { id: "req_from_payload", usage: { prompt_tokens: 10, completion_tokens: 5 } },
      providerRequestId: "  req_from_adapter  ",
    });
    assert.equal(values[8], "req_from_adapter");

    await recordWorkersAIUsage(db, {
      accountId: "acct_1",
      modelId: "@cf/qwen/qwen2.5-coder-32b-instruct",
      usage: { id: "req_from_payload", usage: { prompt_tokens: 10, completion_tokens: 5 } },
    });
    assert.equal(values[8], "req_from_payload");
  });

  it("records Markdown conversion tokens without inventing hidden model neurons", async () => {
    let values: unknown[] = [];
    const db = { prepare() { return { bind(...args: unknown[]) { values = args; return { async run() { return { success: true }; } }; } }; } };
    const result = await recordWorkersAIUsage(db, {
      accountId: "acct_1",
      modelId: "@cloudflare/to-markdown",
      usageKind: "markdown_conversion",
      conversionTokens: 2400,
    });
    assert.equal(result.recorded, true);
    assert.equal(result.estimate.status, "unreported");
    assert.equal(result.estimate.totalNeurons, 0);
    assert.equal(result.estimate.estimatedCostUsd, 0);
    assert.equal(values.includes(2400), true);
    assert.equal(values.includes("workers_ai_markdown_usage_unreported"), true);
  });

  it("keeps the current rate-card snapshot, paid-model gates, and account-level allocation explicit", () => {
    assert.equal(WORKERS_AI_DAILY_FREE_NEURONS, 10_000);
    assert.equal(WORKERS_AI_PRICING_AS_OF, "2026-12-14");
    assert.ok(WORKERS_AI_MODEL_RATES["@cf/meta/llama-3.3-70b-instruct-fp8-fast"]);
    assert.equal(WORKERS_AI_MODEL_RATES["@cf/deepseek-ai/deepseek-v4.1-flash-1214"]?.paidBillingMethodRequired, true);
    assert.equal(WORKERS_AI_MODEL_RATES["@cf/zai-org/glm-5.3-flash"]?.paidBillingMethodRequired, true);
  });
});
