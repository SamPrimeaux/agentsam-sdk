import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareLocalChatMessages } from './local-provider-bridge.mjs';

const png = 'data:image/png;base64,' + Buffer.from('png-sample').toString('base64');
const visionModel = { provider: 'gemini', capabilities: { vision: true, image_input: true } };

test('desktop bridge preserves source bytes in the provider-neutral message contract', () => {
  const messages = prepareLocalChatMessages([
    { role: 'system', content: 'You are AgentSam.' },
    { role: 'user', content: 'Describe the screenshot.', images: [{ mimeType: 'image/png', dataUrl: png }] },
  ], 'gemini', visionModel);
  assert.deepEqual(messages, [
    { role: 'system', content: 'You are AgentSam.' },
    { role: 'user', content: 'Describe the screenshot.', images: [{ mimeType: 'image/png', dataUrl: png }] },
  ]);
});

test('image admission follows the selected model capability, not the provider name', () => {
  for (const provider of ['openai', 'anthropic', 'gemini', 'meta', 'xai', 'cloudflare']) {
    assert.equal(prepareLocalChatMessages([
      { role: 'user', content: 'Describe it.', images: [{ mimeType: 'image/png', dataUrl: png }] },
    ], provider, { provider, capabilities: { vision: true } })[0].images.length, 1);
  }
  assert.throws(() => prepareLocalChatMessages([
    { role: 'user', content: 'Screenshot', images: [{ mimeType: 'image/png', dataUrl: png }] },
  ], 'gemini', { provider: 'gemini', capabilities: { text_output: true } }), /provider_image_input_not_supported/);
});

test('normal text-only turns remain unchanged', () => {
  assert.deepEqual(prepareLocalChatMessages([{ role: 'user', content: 'Hello' }], 'openai'), [{ role: 'user', content: 'Hello' }]);
});

test('rejects untrusted remote image references and oversized payloads', () => {
  assert.throws(() => prepareLocalChatMessages([
    { role: 'user', content: '', images: [{ mimeType: 'image/png', dataUrl: 'https://private.example/image' }] },
  ], 'openai', { capabilities: { vision: true } }), /provider_image_data_invalid/);
  const tooLarge = 'data:image/png;base64,' + 'A'.repeat(7_100_000);
  assert.throws(() => prepareLocalChatMessages([
    { role: 'user', content: '', images: [{ mimeType: 'image/png', dataUrl: tooLarge }] },
  ], 'openai', { capabilities: { vision: true } }), /provider_image_data_invalid/);
});
