import test from 'node:test';
import assert from 'node:assert/strict';
import { createVad, downsample, encodeWav, rms, speakableText, splitSentences } from './audio.ts';

test('rms measures signal energy', () => {
  assert.equal(rms(new Float32Array(0)), 0);
  assert.ok(Math.abs(rms(new Float32Array([0.5, -0.5, 0.5, -0.5])) - 0.5) < 1e-6);
});

test('downsample reduces 48k to 16k by averaging and leaves lower rates untouched', () => {
  const out = downsample(new Float32Array([1, 1, 1, 0, 0, 0]), 48000, 16000);
  assert.deepEqual([...out], [1, 0]);
  const same = new Float32Array([1, 2]);
  assert.equal(downsample(same, 16000, 16000), same);
});

test('encodeWav writes a valid 16-bit mono header and clamps samples', async () => {
  const wav = encodeWav(new Float32Array([0, 1, -1, 2]), 16000);
  const view = new DataView(await wav.arrayBuffer());
  assert.equal(wav.type, 'audio/wav');
  assert.equal(String.fromCharCode(...[0, 1, 2, 3].map(i => view.getUint8(i))), 'RIFF');
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(40, true), 8);
  assert.equal(view.getInt16(46, true), 0x7fff);
  assert.equal(view.getInt16(48, true), -0x8000);
  assert.equal(view.getInt16(50, true), 0x7fff);
});

test('speakableText strips markdown, code and urls for natural speech', () => {
  const spoken = speakableText('## Plan\n- Use `npm run build`\n1. Read [the docs](https://x.test/a)\n```js\nconsole.log(1)\n```\nSee https://example.com now.');
  assert.ok(!/[#`*]|https?:|console\.log/.test(spoken));
  assert.ok(spoken.includes('Code block omitted.'));
  assert.ok(spoken.includes('Read the docs'));
  assert.ok(spoken.includes('link'));
});

test('splitSentences keeps chunks under the limit, in order, without dropping text', () => {
  const text = 'First sentence here. Second one is a bit longer than the first. ' + 'word '.repeat(120).trim() + '.';
  const chunks = splitSentences(text, 80);
  assert.ok(chunks.every(chunk => chunk.length <= 80));
  assert.equal(chunks.join(' ').replace(/\s+/g, ' '), text.replace(/\s+/g, ' '));
  assert.deepEqual(splitSentences('', 80), []);
});

test('vad needs sustained speech to start and a silence hangover to end', () => {
  const vad = createVad({ startMs: 100, endMs: 400, minSpeechMs: 250 });
  assert.equal(vad.push(true, 50), null);
  assert.equal(vad.push(false, 50), null);
  assert.equal(vad.push(true, 60), null);
  assert.equal(vad.push(true, 60), 'start');
  assert.equal(vad.speaking, true);
  for (let i = 0; i < 3; i++) assert.equal(vad.push(true, 100), null);
  assert.equal(vad.push(false, 200), null);
  assert.equal(vad.push(false, 200), 'end');
  assert.equal(vad.speaking, false);
});

test('vad discards blips shorter than the minimum speech length', () => {
  const vad = createVad({ startMs: 100, endMs: 300, minSpeechMs: 600 });
  vad.push(true, 100);
  assert.equal(vad.push(false, 300), 'discard');
});

test('vad.begin hands an in-progress utterance to the listener', () => {
  const vad = createVad({ startMs: 100, endMs: 300, minSpeechMs: 100 });
  vad.begin();
  assert.equal(vad.speaking, true);
  assert.equal(vad.push(false, 300), 'end');
});
