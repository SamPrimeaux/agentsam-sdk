const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const AUDIO_TYPES = new Set([
  "audio/aac", "audio/flac", "audio/mp3", "audio/mpeg", "audio/mp4",
  "audio/ogg", "audio/opus", "audio/wav", "audio/webm", "audio/x-wav",
]);

function clean(value) { return value == null ? "" : String(value).trim(); }

function decodeDataUrl(value, mimeType, allowed, maxBytes, kind) {
  const mime = clean(mimeType).toLowerCase();
  const dataUrl = clean(value);
  const prefix = "data:" + mime + ";base64,";
  if (!allowed.has(mime) || !dataUrl.startsWith(prefix)) {
    throw new Error("provider_" + kind + "_data_invalid");
  }
  const encoded = dataUrl.slice(prefix.length);
  if (!encoded || encoded.length > Math.ceil(maxBytes * 4 / 3) + 8 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("provider_" + kind + "_data_invalid");
  }
  const bytes = Math.floor(encoded.length * 3 / 4) - (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0);
  if (bytes < 1 || bytes > maxBytes) throw new Error("provider_" + kind + "_size_invalid");
  return Object.freeze({ mimeType: mime, dataUrl, data: encoded, bytes });
}

const VISION_ADAPTER_PROVIDERS = new Set([
  "openai", "anthropic", "gemini", "meta", "xai", "grok", "cloudflare", "ollama",
]);
const AUDIO_ADAPTER_PROVIDERS = new Set(["gemini"]);

function providerModalities(record) {
  const candidates = [
    record?.providerCapabilities?.modalities,
    record?.provider_capabilities?.modalities,
    record?.metadata?.input_modalities,
    record?.metadata?.inputModalities,
    record?.capabilities?.input_modalities,
  ];
  return candidates.find(Array.isArray)?.map(value => clean(value).toLowerCase()) || [];
}

export function supportsImageInput(record = {}) {
  const provider = clean(record?.provider).toLowerCase();
  if (!VISION_ADAPTER_PROVIDERS.has(provider)) return false;
  if (record?.runtimeCompatibility?.vision === false || record?.runtime_compatibility?.vision === false ||
      record?.capabilities?.vision === false || record?.capabilities?.image_input === false) return false;
  const modalities = providerModalities(record);
  const capabilityLists = [
    record?.capabilities,
    record?.metadata?.capabilities,
    record?.details?.capabilities,
    record?.model_info?.capabilities,
  ].filter(Array.isArray).flat().map(value => clean(value).toLowerCase());
  return record?.capabilities?.vision === true ||
    record?.capabilities?.image_input === true ||
    record?.runtimeCompatibility?.vision === true ||
    modalities.some(value => ["image", "images", "image_input", "vision"].includes(value)) ||
    capabilityLists.some(value => ["image", "images", "image_input", "vision"].includes(value));
}

export function supportsAudioInput(record = {}) {
  const provider = clean(record?.provider).toLowerCase();
  if (!AUDIO_ADAPTER_PROVIDERS.has(provider)) return false;
  const modalities = providerModalities(record);
  return record?.capabilities?.audio_input === true ||
    modalities.some(value => ["audio", "audio_input"].includes(value));
}

/**
 * Canonical AgentSam media message shape:
 * { role, content, images?: [{ mimeType, dataUrl }], audio?: [{ mimeType, dataUrl }] }
 * Secrets and provider wire formats never enter this contract.
 */
export function normalizeMultimodalMessages(input, modelRecord, { maxImages = 20, maxImageBytes = 5 * 1024 * 1024, maxTotalImageBytes = 24 * 1024 * 1024, maxAudioBytes = 25 * 1024 * 1024 } = {}) {
  if (!Array.isArray(input)) return { messages: input, hasImages: false, hasAudio: false };
  let imageCount = 0;
  let audioCount = 0;
  let imageBytes = 0;
  const messages = input.map((row) => {
    if (!row || typeof row !== "object" || !("role" in row)) return row;
    const images = Array.isArray(row.images) ? row.images : [];
    const audio = Array.isArray(row.audio) ? row.audio : [];
    if (!images.length && !audio.length) return row;
    if (row.role !== "user") throw new Error("provider_media_input_user_message_required");
    if (images.length && !supportsImageInput(modelRecord)) {
      throw new Error("provider_image_input_not_supported_for_selected_model");
    }
    if (audio.length && !supportsAudioInput(modelRecord)) {
      throw new Error("provider_audio_input_not_supported_for_selected_model");
    }
    imageCount += images.length;
    audioCount += audio.length;
    if (imageCount > maxImages) throw new Error("provider_image_input_limit_exceeded");
    const normalizedImages = images.map((image) => decodeDataUrl(
      image?.dataUrl, image?.mimeType, IMAGE_TYPES, maxImageBytes, "image",
    ));
    imageBytes += normalizedImages.reduce((sum, image) => sum + image.bytes, 0);
    if (imageBytes > maxTotalImageBytes) throw new Error("provider_image_budget_exceeded");
    const normalizedAudio = audio.map((item) => decodeDataUrl(
      item?.dataUrl, item?.mimeType, AUDIO_TYPES, maxAudioBytes, "audio",
    ));
    return { ...row, images: normalizedImages, audio: normalizedAudio };
  });
  return { messages, hasImages: imageCount > 0, hasAudio: audioCount > 0 };
}

export function toOpenAIResponsesInput(input, modelRecord) {
  const normalized = normalizeMultimodalMessages(input, modelRecord);
  if (!Array.isArray(normalized.messages)) return normalized.messages;
  return normalized.messages.map((row) => {
    if (!row || typeof row !== "object" || (!row.images?.length && !row.audio?.length)) return row;
    const content = [];
    if (typeof row.content === "string" && row.content.trim()) content.push({ type: "input_text", text: row.content });
    for (const image of row.images || []) content.push({ type: "input_image", image_url: image.dataUrl });
    if ((row.audio || []).length) {
      throw new Error("provider_audio_input_not_supported_for_selected_provider");
    }
    const { images, audio, ...rest } = row;
    return { ...rest, content };
  });
}

export function toAnthropicMessages(input, modelRecord) {
  const normalized = normalizeMultimodalMessages(input, modelRecord);
  if (!Array.isArray(normalized.messages)) return { messages: normalized.messages, instructions: "" };
  const instructions = normalized.messages.filter((row) => row?.role === "system")
    .map((row) => String(row.content || "")).filter(Boolean).join("\n\n");
  const messages = normalized.messages.filter((row) => row?.role !== "system").map((row) => {
    if (!row || typeof row !== "object") return row;
    if (!row.images?.length && !row.audio?.length) {
      return { ...row, content: [{ type: "text", text: String(row.content ?? "") }] };
    }
    const content = [];
    if (typeof row.content === "string" && row.content.trim()) content.push({ type: "text", text: row.content });
    for (const image of row.images || []) {
      content.push({ type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } });
    }
    if (row.audio?.length) throw new Error("provider_audio_input_not_supported_for_selected_model");
    return { role: row.role, content };
  });
  return { messages, instructions };
}

export function toGeminiContents(input, modelRecord) {
  const normalized = normalizeMultimodalMessages(input, modelRecord);
  if (!Array.isArray(normalized.messages)) return { contents: normalized.messages, instructions: "" };
  const instructions = normalized.messages.filter((row) => row?.role === "system")
    .map((row) => String(row.content || "")).filter(Boolean).join("\n\n");
  const contents = normalized.messages.filter((row) => row?.role !== "system").map((row) => {
    if (!row || typeof row !== "object") return row;
    const parts = [];
    if (typeof row.content === "string" && row.content.trim()) parts.push({ text: row.content });
    for (const image of row.images || []) parts.push({ inline_data: { mime_type: image.mimeType, data: image.data } });
    for (const audio of row.audio || []) parts.push({ inline_data: { mime_type: audio.mimeType, data: audio.data } });
    if (!parts.length) parts.push({ text: "" });
    return { role: row.role === "assistant" ? "model" : row.role, parts };
  });
  return { contents, instructions };
}

export function toChatCompletionsMessages(input, modelRecord) {
  const normalized = normalizeMultimodalMessages(input, modelRecord);
  if (!Array.isArray(normalized.messages)) return normalized.messages;
  return normalized.messages.map((row) => {
    if (!row || typeof row !== "object" || (!row.images?.length && !row.audio?.length)) return row;
    const content = [];
    if (typeof row.content === "string" && row.content.trim()) content.push({ type: "text", text: row.content });
    for (const image of row.images || []) content.push({ type: "image_url", image_url: { url: image.dataUrl } });
    if (row.audio?.length) throw new Error("provider_audio_input_not_supported_for_selected_model");
    const { images, audio, ...rest } = row;
    return { ...rest, content };
  });
}

export function toOllamaMessages(input, modelRecord) {
  const normalized = normalizeMultimodalMessages(input, modelRecord);
  if (!Array.isArray(normalized.messages)) return normalized.messages;
  return normalized.messages.map((row) => {
    if (!row || typeof row !== "object") return row;
    const { images, audio, ...rest } = row;
    if (audio?.length) throw new Error("provider_audio_input_not_supported_for_selected_model");
    if (!images?.length) return rest;
    return { ...rest, images: images.map((image) => image.data) };
  });
}
