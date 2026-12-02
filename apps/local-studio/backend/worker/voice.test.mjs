import test from 'node:test';
import assert from 'node:assert/strict';
import { handleVoiceRequest, VOICE_SPEAKERS } from './voice.js';

const call = (path, init = {}, env = {}, who = { userId: 'u1', accountId: 'a1' }) =>
  handleVoiceRequest(new Request(`https://studio.test${path}`, init), env, who);
const json = res => res.json();

test('voice endpoints require a signed-in user', async () => {
  assert.equal((await call('/api/voice/config', {}, {}, {})).status, 401);
});

test('config reports whether the Workers AI binding exists and returns normalized preferences', async () => {
  const off = await json(await call('/api/voice/config'));
  assert.equal(off.available, false);
  assert.deepEqual(off.preferences, { consent: null, speaker: 'asteria' });
  const on = await json(await call('/api/voice/config', {}, { AGENTSAM_WAI: { run: async () => ({}) } }));
  assert.equal(on.available, true);
  assert.deepEqual(on.speakers, [...VOICE_SPEAKERS]);
});

test('transcribe sends base64 audio to Whisper and returns trimmed text', async () => {
  let seen;
  const env = { AGENTSAM_WAI: { run: async (model, input) => { seen = { model, input }; return { text: '  hello there ' }; } } };
  const res = await call('/api/voice/transcribe?language=en', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: new Uint8Array([1, 2, 3]) }, env);
  assert.deepEqual(await json(res), { ok: true, text: 'hello there' });
  assert.equal(seen.model, '@cf/openai/whisper-large-v3-turbo');
  assert.equal(seen.input.audio, btoa('\x01\x02\x03'));
  assert.equal(seen.input.language, 'en');
});

test('transcribe rejects empty audio, wrong content type, cross-origin posts and a missing binding', async () => {
  const env = { AGENTSAM_WAI: { run: async () => ({ text: 'x' }) } };
  assert.equal((await call('/api/voice/transcribe', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: new Uint8Array() }, env)).status, 400);
  assert.equal((await call('/api/voice/transcribe', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' }, env)).status, 415);
  assert.equal((await call('/api/voice/transcribe', { method: 'POST', headers: { 'content-type': 'audio/wav', origin: 'https://evil.test' }, body: new Uint8Array([1]) }, env)).status, 403);
  assert.equal((await call('/api/voice/transcribe', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: new Uint8Array([1]) }, {})).status, 503);
});

test('speak streams mp3 from Aura and validates text and speaker', async () => {
  let seen;
  const env = { AGENTSAM_WAI: { run: async (model, input, options) => { seen = { model, input, options }; return new Response(new Uint8Array([9, 9])); } } };
  const ok = await call('/api/voice/speak', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Hi Sam', speaker: 'luna' }) }, env);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [9, 9]);
  assert.deepEqual(seen.input, { text: 'Hi Sam', speaker: 'luna', encoding: 'mp3' });
  assert.equal(seen.options.returnRawResponse, true);
  for (const body of [{ text: '' }, { text: 'x'.repeat(1201) }, { text: 'hi', speaker: 'nobody' }])
    assert.equal((await call('/api/voice/speak', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, env)).status, 400);
});

test('settings persist consent and speaker inside the existing preferences row without clobbering other namespaces', async () => {
  const env = { DB: { prepare: sql => ({ bind: (...a) => ({
    first: async () => ({ ui_preferences_json: JSON.stringify({ new_tab: { wallpaper: 'forest' } }) }),
    run: async () => { env.written = a[1]; },
  }) }) } };
  const res = await call('/api/voice/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ consent: 'granted', speaker: 'orion' }) }, env);
  assert.deepEqual((await json(res)).preferences, { consent: 'granted', speaker: 'orion' });
  assert.deepEqual(JSON.parse(env.written), { new_tab: { wallpaper: 'forest' }, voice: { consent: 'granted', speaker: 'orion' } });
  assert.equal((await call('/api/voice/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ consent: 'maybe' }) }, env)).status, 400);
});
