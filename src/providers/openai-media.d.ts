import type { AccountMediaModel } from '../models/media-runtime.js';

export function createOpenAIImageGenerationAdapter(options: {
  model: AccountMediaModel & { provider: 'openai'; provider_model_id?: string };
  credential: { value: string; accountId?: string; account_id?: string; provider?: string };
  fetchImpl?: typeof fetch;
}): {
  generate(input: {
    input: { prompt: string; size?: string; variations?: number };
    signal?: AbortSignal;
  }): Promise<{
    ok: true;
    images: Array<{ bytes: Uint8Array; contentType: string; metadata: Record<string, unknown> }>;
    responseIds: string[];
    responseId: string | null;
    revisedPrompt: string | null;
  }>;
};
