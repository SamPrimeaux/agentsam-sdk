import type {
  StudioInventoryModel,
  StudioModelControlOption,
  StudioModelSelection,
} from "./models";

const EFFORT_LABELS: Record<string, string> = {
  auto: "Default",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function reasoningEffortOptions(model: StudioInventoryModel | null | undefined): StudioModelControlOption[] {
  if (!model || model.capabilities?.reasoning_effort !== true) return [];
  const supported = [...new Set((model.reasoning_efforts || []).map(clean).filter(value => value && value !== "auto"))];
  if (!supported.length) return [];
  const providerDefault = clean(model.default_reasoning_effort);
  const includeDefault = !providerDefault || !supported.includes(providerDefault);
  const values = includeDefault ? ["auto", ...supported] : supported;
  const descriptors = model.control_metadata?.reasoning_effort_options || [];
  return values.map(value => {
    const descriptor = descriptors.find(option => clean(option.value) === value);
    return {
      value,
      label: descriptor?.label?.trim() || EFFORT_LABELS[value] || value.replace(/[_-]+/g, " ").replace(/^\w/, letter => letter.toUpperCase()),
      description: descriptor?.description?.trim() || undefined,
      warning: descriptor?.warning?.trim() || undefined,
      requires_confirmation: descriptor?.requires_confirmation === true,
      confirmation_title: descriptor?.confirmation_title?.trim() || undefined,
      confirmation_description: descriptor?.confirmation_description?.trim() || undefined,
    };
  });
}

export function activeReasoningEffort(
  model: StudioInventoryModel | null | undefined,
  selection: StudioModelSelection | null | undefined,
): string {
  const options = reasoningEffortOptions(model);
  const values = new Set(options.map(option => option.value));
  const requested = clean(selection?.reasoning_effort);
  if (requested && values.has(requested)) return requested;
  const providerDefault = clean(model?.default_reasoning_effort);
  if (providerDefault && values.has(providerDefault)) return providerDefault;
  return values.has("auto") ? "auto" : options[0]?.value || "auto";
}

export function reasoningEffortLabel(
  model: StudioInventoryModel | null | undefined,
  value: string,
): string {
  const option = reasoningEffortOptions(model).find(item => item.value === value);
  return option?.label || EFFORT_LABELS[value] || value;
}

export function modelServiceTiers(model: StudioInventoryModel | null | undefined): string[] {
  if (model?.capabilities?.service_tier_adapter !== true) return ["default"];
  const values = [...new Set((model?.service_tiers || []).map(clean).filter(value =>
    value && value !== "batch" && (value === "default" || model?.capabilities?.[value] === true),
  ))];
  if (!values.includes("default")) values.unshift("default");
  return values;
}

export function activeServiceTier(
  model: StudioInventoryModel | null | undefined,
  selection: StudioModelSelection | null | undefined,
): string {
  const values = modelServiceTiers(model);
  const requested = clean(selection?.service_tier);
  return requested && values.includes(requested) ? requested : "default";
}

export function serviceTierControlOptions(model: StudioInventoryModel | null | undefined): StudioModelControlOption[] {
  if (!model || model.capabilities?.service_tier_adapter !== true) return [];
  const descriptors = model.control_metadata?.service_tier_options || [];
  return modelServiceTiers(model).map(value => {
    const descriptor = descriptors.find(option => clean(option.value) === value);
    return {
      value,
      label: descriptor?.label?.trim() || (value === "default" ? "Standard" : value === "fast" ? "Fast" : value === "flex" ? "Flex" : value),
      description: descriptor?.description?.trim() || undefined,
      warning: descriptor?.warning?.trim() || undefined,
      requires_confirmation: descriptor?.requires_confirmation === true,
      confirmation_title: descriptor?.confirmation_title?.trim() || undefined,
      confirmation_description: descriptor?.confirmation_description?.trim() || undefined,
      speed_multiplier: descriptor?.speed_multiplier,
      usage_multiplier: descriptor?.usage_multiplier,
    };
  });
}

export function supportsFastMode(model: StudioInventoryModel | null | undefined): boolean {
  return Boolean(model?.capabilities?.service_tier_adapter === true && model?.capabilities?.fast === true && modelServiceTiers(model).includes("fast"));
}

export function additionalServiceTiers(model: StudioInventoryModel | null | undefined): string[] {
  if (model?.capabilities?.service_tier_adapter !== true) return [];
  return modelServiceTiers(model).filter(value => value !== "default" && value !== "fast");
}

export function serviceTierMultiplier(
  model: StudioInventoryModel | null | undefined,
  tier: string,
): number | null {
  const value = model?.service_tier_multipliers?.[tier];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function fastModeTitle(model: StudioInventoryModel | null | undefined): string {
  const fastOption = model?.control_metadata?.service_tier_options?.find(option => option.value === "fast");
  const speedMultiplier = fastOption?.speed_multiplier;
  const usageMultiplier = fastOption?.usage_multiplier;
  if (typeof speedMultiplier === "number" && Number.isFinite(speedMultiplier) && speedMultiplier > 0) {
    const speed = Number.isInteger(speedMultiplier) ? String(speedMultiplier) : String(Number(speedMultiplier.toFixed(2)));
    if (typeof usageMultiplier === "number" && Number.isFinite(usageMultiplier) && usageMultiplier > 0) {
      const usage = Number.isInteger(usageMultiplier) ? String(usageMultiplier) : String(Number(usageMultiplier.toFixed(2)));
      return `${speed}× speed · ${usage}× usage`;
    }
    return `${speed}× speed · more usage`;
  }
  if (typeof usageMultiplier === "number" && Number.isFinite(usageMultiplier) && usageMultiplier > 0) {
    const usage = Number.isInteger(usageMultiplier) ? String(usageMultiplier) : String(Number(usageMultiplier.toFixed(2)));
    return `Fast processing · ${usage}× usage`;
  }
  const multiplier = serviceTierMultiplier(model, "fast");
  if (multiplier && multiplier > 1) {
    const formatted = Number.isInteger(multiplier) ? String(multiplier) : String(Number(multiplier.toFixed(2)));
    return `Fast processing · ${formatted}× applicable token rates`;
  }
  if (multiplier && multiplier < 1) {
    const formatted = String(Number(((1 - multiplier) * 100).toFixed(1)));
    return `Fast processing · ${formatted}% lower applicable token rates`;
  }
  return "Fast processing · provider usage and pricing may differ";
}

export function activeModelControlWarning(
  model: StudioInventoryModel | null | undefined,
  effort: string,
  tier: string,
): string | null {
  if (!model?.control_metadata) return null;
  const effortWarning = reasoningEffortOptions(model).find(option => option.value === effort)?.warning;
  if (effortWarning) return effortWarning;
  const tierWarning = model.control_metadata.service_tier_options?.find(option => option.value === tier)?.warning;
  if (tierWarning) return tierWarning;
  const warning = model.control_metadata.warnings?.find(item =>
    (!item.reasoning_effort || item.reasoning_effort === effort)
    && (!item.service_tier || item.service_tier === tier),
  );
  return warning?.message || null;
}
