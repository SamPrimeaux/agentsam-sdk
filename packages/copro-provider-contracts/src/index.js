/**
 * Provider-operation vocabulary only; these names do not assert a provider,
 * paid model, feature UI or production renderer is available. An installed
 * adapter must opt into each capability and pass host-side authorization.
 * The CoPro editor/command engine owns timeline and local creative operations.
 */
export const COPRO_PROVIDER_CAPABILITIES = Object.freeze([
  "media.store",
  "media.stream",
  "media.transcribe",
  "media.ocr",
  "media.image.analyze",
  "media.embed",
  "media.convert",
  "media.inspect",
  "media.search",
  "image.generate",
  "image.edit",
  "image.upscale",
  "audio.synthesize",
  "audio.denoise",
  "audio.separate",
  "audio.mix",
  "audio.master",
  "voice.synthesize",
  "voice.direct",
  "speech.align",
  "captions.generate",
  "captions.translate",
  "video.generate",
  "video.analyze",
  "video.stabilize",
  "video.interpolate",
  "video.upscale",
  "scene.render",
  "scene.capture",
  "render.image",
  "render.audio",
  "render.video",
]);

export function defineProviderAdapter({
  id,
  capabilities,
  invoke,
  health,
} = {}) {
  if (!id) throw new Error("copro_provider_id_required");
  if (!Array.isArray(capabilities) || !capabilities.length) {
    throw new Error("copro_provider_capabilities_required");
  }
  for (const capability of capabilities) {
    if (!COPRO_PROVIDER_CAPABILITIES.includes(capability)) {
      throw new Error("copro_provider_capability_unknown:" + capability);
    }
  }
  if (typeof invoke !== "function") throw new Error("copro_provider_invoke_required");

  return Object.freeze({
    id: String(id),
    capabilities: Object.freeze([...new Set(capabilities)]),
    invoke,
    health: typeof health === "function" ? health : async () => ({ ok: true }),
  });
}

export function supportsCapability(adapter, capability) {
  return Boolean(adapter?.capabilities?.includes(capability));
}

export async function invokeCapability(adapter, capability, input) {
  if (!supportsCapability(adapter, capability)) {
    throw new Error("copro_provider_capability_unsupported:" + capability);
  }
  return adapter.invoke(capability, input);
}


/**
 * Bind CoPro's provider-neutral media vocabulary to the authenticated SAM host.
 * Only operations already exposed by that host become available; the adapter
 * never invents a provider, model, credential, or fallback execution path.
 */
/**
 * Bind CoPro's provider-neutral media vocabulary to the authenticated SAM host.
 * Only operations already exposed by that host become available; the adapter
 * never invents a provider, model, credential, or fallback execution path.
 */
export function createSamMediaProviderAdapter({ samAdapter } = {}) {
  if (typeof samAdapter?.canInvoke !== "function" || typeof samAdapter?.invoke !== "function") {
    throw new TypeError("copro_sam_media_adapter_requires_authorized_sam_adapter");
  }
  const canInvoke = operation => samAdapter.canInvoke(operation) === true;
  const operations = {
    "media.transcribe": "media.audio.transcribe",
    "media.ocr": "media.image.ocr",
    "media.image.analyze": "media.image.analyze",
    "video.analyze": "media.video.analyze",
  };
  const capabilities = Object.entries(operations)
    .filter(([, operation]) => canInvoke(operation))
    .map(([capability]) => capability);
  const canInspect = [
    "media.image.analyze", "media.image.ocr", "media.video.inspect", "media.video.analyze",
  ].some(canInvoke);
  if (canInspect) capabilities.push("media.inspect");
  if (!capabilities.length) throw new Error("copro_sam_media_capabilities_unavailable");

  const operationInput = (operation, input = {}) => {
    const fields = {
      "media.image.ocr": ["assetId", "language", "includeWords"],
      "media.image.analyze": ["assetId", "language", "includeWords", "prompt"],
      "media.video.inspect": ["assetId", "sampleCount", "maxWidth", "jpegQuality", "samplingStrategy"],
      "media.video.analyze": ["assetId", "sampleCount", "maxWidth", "jpegQuality", "language", "samplingStrategy", "visionFrameLimit"],
      "media.audio.transcribe": ["assetId", "language", "prompt"],
    }[operation];
    if (!fields) throw new Error("copro_sam_media_operation_unavailable:" + operation);
    const sourceAssetId = input.assetId || input.sourceAssetId;
    const output = {};
    for (const field of fields) {
      if (field === "assetId" && sourceAssetId) output.assetId = sourceAssetId;
      else if (field !== "assetId" && input[field] !== undefined) output[field] = input[field];
    }
    if (!output.assetId) throw new Error("copro_media_asset_id_required");
    return output;
  };

  const inspectOperation = input => {
    const kind = String(input?.mediaType || input?.kind || input?.mimeType || "").toLowerCase();
    if (kind === "video" || kind.startsWith("video/")) {
      if (canInvoke("media.video.inspect")) return "media.video.inspect";
      if (canInvoke("media.video.analyze")) return "media.video.analyze";
    }
    if (kind === "image" || kind.startsWith("image/")) {
      if (canInvoke("media.image.analyze")) return "media.image.analyze";
      if (canInvoke("media.image.ocr")) return "media.image.ocr";
    }
    throw new Error("copro_media_inspect_requires_supported_media_kind");
  };

  return defineProviderAdapter({
    id: "agentsam-sam-media",
    capabilities,
    invoke: async (capability, input) => {
      const operation = capability === "media.inspect" ? inspectOperation(input) : operations[capability];
      if (!operation || !canInvoke(operation)) {
        throw new Error("copro_sam_media_operation_unavailable:" + capability);
      }
      const result = await samAdapter.invoke(operation, operationInput(operation, input));
      if (result?.ok === false) {
        const code = result.error?.code || result.error || "sam_media_operation_failed";
        throw new Error(String(code));
      }
      return result?.data ?? result;
    },
    health: async () => ({ ok: true, capabilities: [...capabilities] }),
  });
}

/**
 * Produce concrete handler functions for the canonical MovieMode capability IDs.
 * Hosts should expose only these returned handlers and still re-authorize each
 * project/asset operation at their server/native boundary.
 */
export function createSamMediaCapabilityHandlers({ adapter } = {}) {
  if (!adapter?.capabilities) throw new TypeError("copro_sam_media_provider_adapter_required");
  const handlers = {};
  const bind = (handler, capability) => {
    if (supportsCapability(adapter, capability)) {
      handlers[handler] = input => invokeCapability(adapter, capability, input);
    }
  };
  bind("media.image.ocr", "media.ocr");
  bind("media.image.analyze", "media.image.analyze");
  bind("media.video.analyze", "video.analyze");
  bind("generation.audio.transcribe", "media.transcribe");
  return Object.freeze(handlers);
}
