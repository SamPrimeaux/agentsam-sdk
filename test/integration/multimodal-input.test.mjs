import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeMultimodalMessages,
  supportsImageInput,
  supportsAudioInput,
  toOpenAIResponsesInput,
  toAnthropicMessages,
  toGeminiContents,
  toChatCompletionsMessages,
  toOllamaMessages,
} from '../../src/providers/multimodal-input.js';

const png = 'data:image/png;base64,' + Buffer.from('png-sample').toString('base64');
const wav = 'data:audio/wav;base64,' + Buffer.from('wav-sample').toString('base64');
const imageTurn = [{ role: 'user', content: 'Read this screen.', images: [{ mimeType: 'image/png', dataUrl: png }] }];
const audioTurn = [{ role: 'user', content: 'Transcribe this recording.', audio: [{ mimeType: 'audio/wav', dataUrl: wav }] }];
const vision = { provider: 'openai', capabilities: { vision: true, image_input: true } };
const anthropicVision = { provider: 'anthropic', capabilities: { vision: true, image_input: true } };
const geminiVision = { provider: 'gemini', capabilities: { vision: true, image_input: true } };
const ollamaVision = { provider: 'ollama', capabilities: { vision: true, image_input: true } };
const audioVision = { provider: 'gemini', capabilities: { vision: true, image_input: true, audio_input: true } };

test('normalizes media inputs only when the exact model declares the required modality', () => {
  assert.equal(normalizeMultimodalMessages(imageTurn, vision).hasImages, true);
  assert.equal(normalizeMultimodalMessages(audioTurn, audioVision).hasAudio, true);
  assert.throws(() => normalizeMultimodalMessages(imageTurn, { capabilities: { text_output: true } }), /provider_image_input_not_supported/);
  assert.throws(() => normalizeMultimodalMessages(audioTurn, vision), /provider_audio_input_not_supported/);
});

test('maps images to OpenAI Responses input_image blocks', () => {
  assert.deepEqual(toOpenAIResponsesInput(imageTurn, vision), [{
    role: 'user',
    content: [
      { type: 'input_text', text: 'Read this screen.' },
      { type: 'input_image', image_url: png },
    ],
  }]);
});

test('maps images to Anthropic base64 source blocks', () => {
  const result = toAnthropicMessages(imageTurn, anthropicVision);
  assert.equal(result.instructions, '');
  assert.deepEqual(result.messages[0].content, [
    { type: 'text', text: 'Read this screen.' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from('png-sample').toString('base64') } },
  ]);
});

test('maps images and audio to Gemini inline_data parts', () => {
  const image = toGeminiContents(imageTurn, geminiVision).contents[0];
  assert.deepEqual(image.parts, [
    { text: 'Read this screen.' },
    { inline_data: { mime_type: 'image/png', data: Buffer.from('png-sample').toString('base64') } },
  ]);
  const audio = toGeminiContents(audioTurn, audioVision).contents[0];
  assert.deepEqual(audio.parts, [
    { text: 'Transcribe this recording.' },
    { inline_data: { mime_type: 'audio/wav', data: Buffer.from('wav-sample').toString('base64') } },
  ]);
});

test('maps images to OpenAI-compatible chat-completions content parts', () => {
  assert.deepEqual(toChatCompletionsMessages(imageTurn, vision), [{
    role: 'user',
    content: [
      { type: 'text', text: 'Read this screen.' },
      { type: 'image_url', image_url: { url: png } },
    ],
  }]);
});

test('maps images to Ollama image payloads', () => {
  assert.deepEqual(toOllamaMessages(imageTurn, ollamaVision), [{
    role: 'user',
    content: 'Read this screen.',
    images: [Buffer.from('png-sample').toString('base64')],
  }]);
});

test('rejects unsupported image/audio types, roles, malformed data and oversized images', () => {
  assert.throws(() => normalizeMultimodalMessages([{ role: 'assistant', content: 'bad', images: [{ mimeType: 'image/png', dataUrl: png }] }], vision), /provider_media_input_user_message_required/);
  assert.throws(() => normalizeMultimodalMessages([{ role: 'user', content: 'bad', images: [{ mimeType: 'image/gif', dataUrl: 'data:image/gif;base64,R0lGODlh' }] }], vision), /provider_image_data_invalid/);
  assert.throws(() => normalizeMultimodalMessages([{ role: 'user', content: 'bad', images: [{ mimeType: 'image/png', dataUrl: 'https://example.com/x.png' }] }], vision), /provider_image_data_invalid/);
  const huge = 'data:image/png;base64,' + 'A'.repeat(7_100_000);
  assert.throws(() => normalizeMultimodalMessages([{ role: 'user', content: 'bad', images: [{ mimeType: 'image/png', dataUrl: huge }] }], vision), /provider_image_data_invalid/);
});

test('resolves modality from normalized provider facts while respecting runtime vetoes', () => {
  assert.equal(supportsImageInput({
    provider: 'anthropic',
    providerCapabilities: { modalities: ['text', 'image'] },
    runtimeCompatibility: { vision: true },
  }), true);
  assert.equal(supportsImageInput({
    provider: 'anthropic',
    providerCapabilities: { modalities: ['text', 'image'] },
    runtimeCompatibility: { vision: false },
  }), false);
  assert.equal(supportsImageInput({ provider: 'gemini', capabilities: { vision: true } }), true);
  assert.equal(supportsImageInput({ provider: 'unknown', capabilities: { vision: true } }), false);
  assert.equal(supportsImageInput({ provider: 'ollama', capabilities: ['completion', 'vision'] }), true);
  assert.equal(supportsAudioInput({ provider: 'gemini', capabilities: { audio_input: true } }), true);
  assert.equal(supportsAudioInput({ provider: 'cloudflare', capabilities: { audio_input: true } }), false);
});

test('audio modality is advertised only when a real provider adapter exists', () => {
  assert.equal(supportsAudioInput({ provider: 'gemini', capabilities: { audio_input: true } }), true);
  assert.equal(supportsAudioInput({ provider: 'openai', capabilities: { audio_input: true } }), false);
  const audioTurn = [{ role: 'user', content: 'Transcribe.', audio: [{ mimeType: 'audio/wav', dataUrl: 'data:audio/wav;base64,' + Buffer.from('wav').toString('base64') }] }];
  assert.throws(() => toOpenAIResponsesInput(audioTurn, { provider: 'openai', capabilities: { audio_input: true } }), /provider_audio_input_not_supported_for_selected_model/);
});

test('SDK image defaults match the shared MEDIA_LIMITS source', () => {
  const src = readFileSync(new URL('../../packages/agentsam-assets-core/src/limits.ts', import.meta.url), 'utf8');
  const MiB = 1024 * 1024;
  const perMessage = Number(/perMessage:\s*(\d+)/.exec(src)[1]);
  const bytesEach = Number(/bytesEach:\s*(\d+)\s*\*\s*MiB/.exec(src)[1]) * MiB;
  const bytesTotal = Number(/bytesTotal:\s*(\d+)\s*\*\s*MiB/.exec(src)[1]) * MiB;
  const turn = (count, dataUrl) => [{ role: 'user', content: 'x', images: Array.from({ length: count }, () => ({ mimeType: 'image/png', dataUrl })) }];
  assert.equal(normalizeMultimodalMessages(turn(perMessage, png), vision).hasImages, true);
  assert.throws(() => normalizeMultimodalMessages(turn(perMessage + 1, png), vision), /provider_image_input_limit_exceeded/);
  const big = 'data:image/png;base64,' + Buffer.alloc(bytesEach, 1).toString('base64');
  const fits = Math.floor(bytesTotal / bytesEach);
  assert.ok(fits + 1 <= perMessage);
  assert.equal(normalizeMultimodalMessages(turn(fits, big), vision).hasImages, true);
  assert.throws(() => normalizeMultimodalMessages(turn(fits + 1, big), vision), /provider_image_budget_exceeded/);
  assert.throws(() => normalizeMultimodalMessages(turn(1, 'data:image/png;base64,' + Buffer.alloc(bytesEach + 1, 1).toString('base64')), vision), /provider_image_size_invalid/);
});
