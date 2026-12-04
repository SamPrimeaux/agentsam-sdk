/** SDK-native media adapters built on the provider's canonical transport. */
import { createOpenAIResponsesAdapter } from './openai-responses.js';

function fail(code, details = {}) {
  const error = new Error(code);
  error.code = code;
  Object.assign(error, details);
  throw error;
}

function contentType(format) {
  const value = String(format || 'png').toLowerCase();
  if (!['png', 'webp', 'jpeg', 'gif', 'svg'].includes(value)) return 'image/png';
  return value === 'jpeg' ? 'image/jpeg' : `image/${value}`;
}

export function createOpenAIImageGenerationAdapter({ model, credential, fetchImpl = fetch } = {}) {
  if (String(model?.provider || '').toLowerCase() !== 'openai') fail('openai_image_model_required');
  if (model?.capabilities?.image_generation !== true) fail('model_image_generation_capability_required');
  if (typeof credential?.value !== 'string' || !credential.value.trim()) fail('openai_account_credential_required');

  const modelId = String(model.provider_model_id || model.model_id || '').trim();
  if (!modelId) fail('account_model_id_required');
  const modelRecord = { ...model, provider: 'openai', provider_model_id: modelId };
  const client = createOpenAIResponsesAdapter({ apiKey: credential.value, modelRecord, fetchImpl });

  return Object.freeze({
    async generate({ input = {}, signal } = {}) {
      const prompt = String(input.prompt || '').trim();
      if (!prompt) fail('prompt_required');
      const variations = Number.isInteger(input.variations) ? Math.min(8, Math.max(1, input.variations)) : 1;
      const images = [];
      const responseIds = [];
      let revisedPrompt = null;

      for (let index = 0; index < variations; index += 1) {
        const tool = {
          type: 'image_generation',
          action: 'generate',
          ...(input.size ? { size: String(input.size) } : {}),
        };
        const response = await client.create({
          model: modelId,
          modelRecord,
          input: prompt,
          tools: [tool],
          toolChoice: { type: 'image_generation' },
          store: false,
          signal,
        });
        const calls = (response.raw?.output || []).filter((item) => item?.type === 'image_generation_call');
        const completed = calls.filter((item) => item.status === 'completed' && typeof item.result === 'string' && item.result.length);
        if (!completed.length) {
          const failed = calls.find((item) => item.status === 'failed' || item.error);
          fail(failed?.error?.code || 'openai_image_generation_result_missing', {
            message: failed?.error?.message || null,
            responseId: response.response_id || null,
          });
        }
        for (const item of completed) {
          const bytes = Buffer.from(item.result, 'base64');
          if (!bytes.byteLength) fail('openai_image_generation_result_invalid');
          images.push({
            bytes,
            contentType: contentType(item.output_format),
            metadata: {
              revisedPrompt: item.revised_prompt || null,
              size: item.size || input.size || null,
              quality: item.quality || null,
              action: item.action || 'generate',
            },
          });
          revisedPrompt = item.revised_prompt || revisedPrompt;
        }
        if (response.response_id) responseIds.push(response.response_id);
      }

      return { ok: true, images, responseIds, responseId: responseIds.at(-1) || null, revisedPrompt };
    },
  });
}
