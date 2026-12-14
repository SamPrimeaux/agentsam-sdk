import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StudioInventoryModel } from "./models";
import {
  activeModelControlWarning,
  activeReasoningEffort,
  activeServiceTier,
  additionalServiceTiers,
  fastModeTitle,
  modelServiceTiers,
  reasoningEffortLabel,
  reasoningEffortOptions,
  supportsFastMode,
} from "./model-controls";

function model(overrides: Partial<StudioInventoryModel> = {}): StudioInventoryModel {
  return {
    provider: "openai",
    model_id: "gpt-6-sol",
    label: "GPT-6 Sol",
    reasoning_efforts: ["none", "low", "medium", "high"],
    default_reasoning_effort: "medium",
    service_tiers: ["default", "fast", "flex", "batch"],
    service_tier_multipliers: { default: 1, fast: 2, flex: 0.5 },
    capabilities: { reasoning_effort: true, service_tier_adapter: true, fast: true, flex: true },
    ...overrides,
  };
}

describe("provider-aware model controls", () => {
  it("uses each model's declared reasoning levels and default", () => {
    const record = model();
    assert.deepEqual(reasoningEffortOptions(record).map(option => option.value), ["none", "low", "medium", "high"]);
    assert.equal(activeReasoningEffort(record, { provider: "openai", model_id: record.model_id }), "medium");
    assert.equal(activeReasoningEffort(record, { provider: "openai", model_id: record.model_id, reasoning_effort: "low" }), "low");
    assert.equal(reasoningEffortLabel(record, "none"), "None");
  });

  it("offers provider default when the model does not publish a default effort", () => {
    const record = model({ provider: "meta", model_id: "muse-spark-1.3", default_reasoning_effort: null, reasoning_efforts: ["minimal", "low", "medium", "high", "max"], service_tiers: ["default"], capabilities: { reasoning_effort: true } });
    assert.equal(reasoningEffortOptions(record)[0]?.value, "auto");
    assert.equal(activeReasoningEffort(record, { provider: "meta", model_id: record.model_id }), "auto");
    assert.equal(supportsFastMode(record), false);
  });

  it("exposes fast only when both the model capability and tier are verified", () => {
    const record = model();
    assert.equal(supportsFastMode(record), true);
    assert.equal(activeServiceTier(record, { provider: "openai", model_id: record.model_id, service_tier: "fast" }), "fast");
    assert.equal(fastModeTitle(record), "Fast processing · 2× applicable token rates");
    assert.deepEqual(additionalServiceTiers(record), ["flex"]);
    assert.deepEqual(modelServiceTiers(record), ["default", "fast", "flex"]);
    assert.equal(supportsFastMode(model({ capabilities: { fast: false } })), false);
  });

  it("uses provider-declared speed and usage multipliers instead of hardcoded claims", () => {
    const record = model({
      control_metadata: {
        service_tier_options: [{ value: "fast", speed_multiplier: 1.5, usage_multiplier: 1.5 }],
      },
    });
    assert.equal(fastModeTitle(record), "1.5× speed · 1.5× usage");
  });

  it("shows only provider-supplied control warnings for the active setting", () => {
    const record = model({
      control_metadata: {
        reasoning_effort_options: [{ value: "high", label: "High", warning: "This model may take longer at high effort.", requires_confirmation: true, confirmation_title: "Use high effort?", confirmation_description: "This may use more resources." }],
        warnings: [{ message: "Priority processing uses higher token rates.", service_tier: "fast", severity: "warning" }],
      },
    });
    assert.equal(activeModelControlWarning(record, "high", "default"), "This model may take longer at high effort.");
    assert.equal(reasoningEffortOptions(record).find(option => option.value === "high")?.requires_confirmation, true);
    assert.equal(activeModelControlWarning(record, "medium", "fast"), "Priority processing uses higher token rates.");
    assert.equal(activeModelControlWarning(record, "medium", "default"), null);
  });
});
