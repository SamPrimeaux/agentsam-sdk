export type StudioModelSelection = {
  provider: string;
  model_id: string;
  reasoning_effort?: string;
  service_tier?: string;
};

export type StudioModelControlOption = {
  value: string;
  label?: string;
  description?: string;
  warning?: string;
  speed_multiplier?: number;
  usage_multiplier?: number;
  requires_confirmation?: boolean;
  confirmation_title?: string;
  confirmation_description?: string;
};

export type StudioModelControlWarning = {
  message: string;
  reasoning_effort?: string;
  service_tier?: string;
  severity?: "info" | "warning";
};

export type StudioModelControlMetadata = {
  reasoning_effort_options?: StudioModelControlOption[];
  service_tier_options?: StudioModelControlOption[];
  warnings?: StudioModelControlWarning[];
  reasoning_parameter?: string | null;
  service_tier_parameter?: string | null;
};

export type StudioInventoryModel = {
  provider: string;
  model_id: string;
  model_key?: string | null;
  label: string;
  description?: string | null;
  availability?: string;
  context_window?: number | null;
  reasoning_efforts?: string[];
  default_reasoning_effort?: string | null;
  service_tiers?: string[];
  service_tier_multipliers?: Record<string, number>;
  control_metadata?: StudioModelControlMetadata;
  capabilities?: Record<string, unknown>;
  chat_eligible?: boolean;
  eligibility_reason?: string | null;
  eligibility_source?: string;
  hint?: string;
  credential_id?: string | null;
  credential_name?: string | null;
  credential_last4?: string | null;
  credential_source?: string | null;
  availability_status?: "available" | "not_returned" | "stale" | string;
  visible?: boolean;
};

/** @deprecated Static catalog removed — inventory API is the authority. Kept empty for type migration. */
export const STUDIO_MODELS: StudioInventoryModel[] = [];

export const DEFAULT_SELECTION: StudioModelSelection = {
  provider: "",
  model_id: "",
};

export function preferredChatModel(models: readonly StudioInventoryModel[]): StudioInventoryModel | null {
  return models.find(model => model.availability === "available") ?? models[0] ?? null;
}


export function selectionKey(sel: StudioModelSelection | null | undefined): string {
  if (!sel?.provider || !sel?.model_id) return "";
  return `${sel.provider}:${sel.model_id}`;
}

export function parseSelectionKey(value: string | null | undefined): StudioModelSelection | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (raw.includes(":")) {
    const idx = raw.indexOf(":");
    return { provider: raw.slice(0, idx), model_id: raw.slice(idx + 1) };
  }
  // Legacy bare model ids are intentionally rejected for chat — force re-pick.
  return null;
}

export function shortLabel(model: StudioInventoryModel): string {
  const label = model.label || model.model_id || "";
  if (label.length <= 20) return label;
  return label.slice(0, 18) + "…";
}
