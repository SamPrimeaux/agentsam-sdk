/**
 * Provider-specific Chat Completions body translation.
 * Keep a shared internal shape (`max_tokens`) and map per upstream contract.
 */

export type StudioChatUpstreamBody = {
  model: string;
  stream?: boolean;
  temperature?: number;
  max_tokens?: number;
  messages: unknown;
  reasoning_effort?: string;
  [key: string]: unknown;
};

/**
 * Build the Studio chat payload without guessing optional model sampling controls.
 * The selected provider/model is resolved from credential-scoped discovery at the
 * request boundary. Until a validated per-model parameter contract supplies an
 * explicit value, the provider's own sampling defaults must remain authoritative.
 *
 * This function intentionally accepts no temperature/top_p option. Those settings
 * must not leak in from a shared UI or a generic agent preset.
 */
export function buildStudioChatBody(input: {
  model: string;
  stream: boolean;
  maxTokens: number;
  messages: unknown;
}): StudioChatUpstreamBody {
  return {
    model: input.model,
    stream: input.stream,
    max_tokens: input.maxTokens,
    messages: input.messages,
  };
}

/**
 * OpenAI Chat Completions rejects `max_tokens` for o-series / newer models and
 * requires `max_completion_tokens`. Anthropic and others keep their own fields.
 */
export function translateStudioChatUpstreamBody(
  provider: string,
  body: StudioChatUpstreamBody,
): StudioChatUpstreamBody {
  const id = String(provider || "").trim().toLowerCase();
  if (id !== "openai") return body;

  // The Studio has no capability-validated sampling overrides. Strip legacy
  // shared temperature/top_p presets rather than sending unsupported 0.6 to
  // reasoning models, which may accept only the provider default.
  const { max_tokens, temperature: _legacyTemperature, top_p: _legacyTopP, ...rest } = body;
  if (typeof max_tokens !== "number" || !Number.isFinite(max_tokens)) {
    return rest as StudioChatUpstreamBody;
  }
  return {
    ...rest,
    max_completion_tokens: Math.max(1, Math.floor(max_tokens)),
  };
}


/**
 * Chat Completions rejects function tools combined with `reasoning_effort` on
 * reasoning models (the upstream suggests /v1/responses or dropping effort).
 * The Studio streams chat SSE, so tools win and reasoning falls back to the
 * provider default. Only the OpenAI-compatible lanes that actually send
 * `reasoning_effort` (openai, meta) are touched; every other lane passes
 * through unchanged.
 */
export function stripReasoningEffortForFunctionTools(
  provider: string,
  body: StudioChatUpstreamBody,
): StudioChatUpstreamBody {
  const id = String(provider || "").trim().toLowerCase();
  if (id !== "openai" && id !== "meta") return body;
  if (!body || typeof body !== "object") return body;
  if (!("tools" in body) || !("reasoning_effort" in body)) return body;
  const { reasoning_effort: _droppedForToolCompatibility, ...rest } = body;
  return rest as StudioChatUpstreamBody;
}

export type StudioModelControlCapabilities = Record<string, unknown>;

type StudioModelControlAdapter = {
  applyReasoningEffort?: (
    body: StudioChatUpstreamBody,
    effort: string,
    capabilities: StudioModelControlCapabilities,
  ) => void;
  applyServiceTier?: (
    body: StudioChatUpstreamBody,
    tier: string,
    capabilities: StudioModelControlCapabilities,
  ) => void;
};

const STUDIO_MODEL_CONTROL_ADAPTERS: Readonly<Record<string, StudioModelControlAdapter>> = Object.freeze({
  openai: {
    applyReasoningEffort(body, effort, capabilities) {
      if (capabilities.reasoning_effort !== true) throw new Error("reasoning_effort_adapter_unavailable");
      body.reasoning_effort = effort;
    },
    applyServiceTier(body, tier, capabilities) {
      if (capabilities.service_tier_adapter !== true || capabilities[tier] !== true) {
        throw new Error("service_tier_adapter_unavailable");
      }
      body.service_tier = tier;
    },
  },
  meta: {
    applyReasoningEffort(body, effort, capabilities) {
      if (capabilities.reasoning_effort !== true) throw new Error("reasoning_effort_adapter_unavailable");
      body.reasoning_effort = effort;
    },
  },
  gemini: {
    applyReasoningEffort(body, effort, capabilities) {
      if (capabilities.thinking !== true || capabilities.reasoning_effort !== true) {
        throw new Error("reasoning_effort_adapter_unavailable");
      }
      const supported = new Set(["minimal", "low", "medium", "high", "xhigh"]);
      if (!supported.has(effort)) throw new Error("reasoning_effort_adapter_unavailable");
      const existing = body.generationConfig && typeof body.generationConfig === "object"
        ? body.generationConfig as Record<string, unknown> : {};
      const thinking = existing.thinkingConfig && typeof existing.thinkingConfig === "object"
        ? existing.thinkingConfig as Record<string, unknown> : {};
      body.generationConfig = {
        ...existing,
        thinkingConfig: { ...thinking, thinkingLevel: effort.toUpperCase() },
      };
    },
  },
});

export function applyStudioModelControls(
  provider: string,
  body: StudioChatUpstreamBody,
  controls: {
    reasoningEffort?: string | null;
    serviceTier?: string | null;
    capabilities?: StudioModelControlCapabilities;
  } = {},
): StudioChatUpstreamBody {
  const id = String(provider || "").trim().toLowerCase();
  const capabilities = controls.capabilities || {};
  const effort = String(controls.reasoningEffort || "auto").trim().toLowerCase();
  const tier = String(controls.serviceTier || "default").trim().toLowerCase();
  const adapter = STUDIO_MODEL_CONTROL_ADAPTERS[id];
  const next: StudioChatUpstreamBody = { ...body };

  if (effort !== "auto") {
    if (!adapter?.applyReasoningEffort) throw new Error("reasoning_effort_adapter_unavailable");
    adapter.applyReasoningEffort(next, effort, capabilities);
  }

  if (tier !== "default") {
    if (!adapter?.applyServiceTier) throw new Error("service_tier_adapter_unavailable");
    adapter.applyServiceTier(next, tier, capabilities);
  }

  return next;
}
