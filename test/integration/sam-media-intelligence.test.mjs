import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  createTesseractOcrEngine,
  createTesseractOcrOperations,
} from '../../src/sam/adapters/tesseract-ocr.js';
import { createAudioTranscriptionOperations } from '../../src/sam/adapters/audio-transcription.js';

const identity = { accountId: 'acct_media_test', actorId: 'actor_media_test', installationId: 'install_media_test' };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function mediaStore({ contentType, bytes }) {
  const writes = [];
  return {
    writes,
    async getOwnedAsset({ assetId, accountId, installationId }) {
      if (accountId !== identity.accountId || installationId !== identity.installationId) return null;
      return { id: assetId, accountId, installationId, contentType, bytes, sha256: sha(bytes) };
    },
    async writeDerivative(input) {
      writes.push(input);
      return { id: 'derivative_' + writes.length };
    },
  };
}

async function fakeTesseract(directory) {
  const executable = path.join(directory, 'tesseract-fixture');
  const script = [
    '#!/usr/bin/env node',
    "if (process.argv.includes('--version')) {",
    "  process.stdout.write('tesseract v5.3.0' + String.fromCharCode(10));",
    '} else {',
    "  const tab = String.fromCharCode(9);",
    "  const newline = String.fromCharCode(10);",
    "  const rows = [",
    "    ['level','page_num','block_num','par_num','line_num','word_num','left','top','width','height','conf','text'],",
    "    ['5','1','1','1','1','1','10','20','50','15','96.5','Settings'],",
    "    ['5','1','1','1','1','2','65','20','30','15','94.0','Menu'],",
    "  ];",
    "  process.stdout.write(rows.map(row => row.join(tab)).join(newline) + newline);",
    '}',
  ].join(String.fromCharCode(10));
  await fs.writeFile(executable, script, { mode: 0o700 });
  await fs.chmod(executable, 0o700);
  return executable;
}
test('Tesseract OCR creates a source-linked report with text, boxes and confidence', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sam-ocr-test-'));
  try {
    const executable = await fakeTesseract(directory);
    const ocrEngine = createTesseractOcrEngine({ executable });
    const bytes = Buffer.from('image fixture');
    const store = mediaStore({ contentType: 'image/png', bytes });
    const operations = createTesseractOcrOperations({
      assetStore: store,
      resolveTrustedContext: async () => identity,
      authorize: async () => true,
      ocrEngine,
    });
    const operation = operations.find(row => row.id === 'media.image.ocr');
    assert.ok(operation);
    const result = await operation.handler({ assetId: 'image_1', language: 'eng' }, {});
    assert.equal(result.schema, 'agentsam.media.ocr.v1');
    assert.equal(result.ocr.text, 'Settings Menu');
    assert.equal(result.ocr.wordCount, 2);
    assert.equal(result.ocr.meanConfidence, 95.25);
    assert.deepEqual(result.ocr.words[0].box, { x: 10, y: 20, width: 50, height: 15 });
    assert.equal(result.analysisAssetId, 'derivative_1');
    assert.equal(result.originalPreserved, true);
    const saved = JSON.parse(store.writes[0].bytes.toString('utf8'));
    assert.equal(saved.sourceAssetId, 'image_1');
    assert.equal(saved.sourceSha256, sha(bytes));
    assert.equal(store.writes[0].contentType, 'application/vnd.agentsam.media-ocr+json');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('vision-assisted image analysis reuses OCR and records the exact model identity', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sam-image-analysis-'));
  try {
    const executable = await fakeTesseract(directory);
    const ocrEngine = createTesseractOcrEngine({ executable });
    const store = mediaStore({ contentType: 'image/jpeg', bytes: Buffer.from('image fixture') });
    const operations = createTesseractOcrOperations({
      assetStore: store,
      resolveTrustedContext: async () => identity,
      authorize: async request => request.policy.effect === 'billable',
      ocrEngine,
      modelIdentity: { provider: 'gemini', model: 'gemini-vision-exact' },
      visionAnalyze: async ({ images }) => {
        assert.equal(images.length, 1);
        return { provider: 'gemini', model: 'gemini-vision-exact', text: 'A settings panel is open.' };
      },
    });
    const operation = operations.find(row => row.id === 'media.image.analyze');
    const result = await operation.handler({ assetId: 'image_2' }, {});
    assert.equal(result.schema, 'agentsam.media.image-analysis.v1');
    assert.equal(result.ocr.text, 'Settings Menu');
    assert.equal(result.visualAnalysis.text, 'A settings panel is open.');
    assert.deepEqual(result.model, { provider: 'gemini', model: 'gemini-vision-exact' });
    assert.equal(store.writes[0].metadata.analysisType, 'image');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('audio transcription saves transcript evidence without modifying the original', async () => {
  const bytes = Buffer.from('audio fixture');
  const store = mediaStore({ contentType: 'audio/mpeg', bytes });
  const operations = createAudioTranscriptionOperations({
    assetStore: store,
    resolveTrustedContext: async () => identity,
    authorize: async request => request.policy.effect === 'billable',
    modelIdentity: { provider: 'gemini', model: 'gemini-audio-exact' },
    transcribeAudio: async ({ mimeType, language }) => {
      assert.equal(mimeType, 'audio/mpeg');
      assert.equal(language, 'en');
      return {
        provider: 'gemini', model: 'gemini-audio-exact', language: 'en',
        text: 'Open the settings menu.',
        segments: [{ start: 0, end: 1.25, text: 'Open the settings menu.' }],
        timing: 'provider',
        usage: { input_tokens: 100, output_tokens: 20 },
      };
    },
  });
  const operation = operations[0];
  assert.equal(operation.id, 'media.audio.transcribe');
  const result = await operation.handler({ assetId: 'audio_1', language: 'en' }, {});
  assert.equal(result.schema, 'agentsam.media.transcript.v1');
  assert.equal(result.text, 'Open the settings menu.');
  assert.equal(result.timing, 'provider');
  assert.equal(result.transcriptAssetId, 'derivative_1');
  assert.equal(result.model.provider, 'gemini');
  const saved = JSON.parse(store.writes[0].bytes.toString('utf8'));
  assert.equal(saved.sourceSha256, sha(bytes));
  assert.equal(store.writes[0].contentType, 'application/vnd.agentsam.media-transcript+json');
});
