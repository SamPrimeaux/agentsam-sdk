import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mediaKindForPath, mimeTypeForPath, isTextPath, isLikelyTextBytes, isMarkdownPath, isHtmlPath, MAX_EDITOR_TEXT_CHARS } from './media.ts';

test('classifies media for the shared IDE without routing binary files through Monaco', () => {
  assert.equal(mediaKindForPath('assets/photo.webp'), 'image');
  assert.equal(mediaKindForPath('videos/intro.MP4'), 'video');
  assert.equal(mediaKindForPath('audio/theme.wav'), 'audio');
  assert.equal(mediaKindForPath('docs/guide.pdf'), 'pdf');
  assert.equal(mediaKindForPath('assets/clip', 'video/quicktime'), 'video');
  assert.equal(mediaKindForPath('assets/voice', 'audio/mpeg'), 'audio');
  assert.equal(mediaKindForPath('assets/clip.ogg', 'video/ogg'), 'video');
  assert.equal(mediaKindForPath('assets/unknown', 'image/avif'), 'image');
  assert.equal(mediaKindForPath('src/main.ts'), null);
  assert.equal(mediaKindForPath('docs/guide.md'), null);
});

test('recognizes editable document source and original HTML previews', () => {
  assert.equal(isMarkdownPath('README.md'), true);
  assert.equal(isMarkdownPath('article.MDX'), true);
  assert.equal(isHtmlPath('page/index.HTML'), true);
  assert.equal(isHtmlPath('src/index.tsx'), false);
  assert.equal(MAX_EDITOR_TEXT_CHARS, 500_000);
});


test('classifies text and binary data without decoding binary files as Monaco text', () => {
  assert.equal(mimeTypeForPath('assets/logo.png', 'application/octet-stream'), 'image/png');
  assert.equal(isTextPath('src/main.ts', 'application/octet-stream'), true);
  assert.equal(isTextPath('assets/model.bin', 'application/octet-stream'), false);
  assert.equal(isLikelyTextBytes(new TextEncoder().encode('const answer = 42;')), true);
  assert.equal(isLikelyTextBytes(Uint8Array.from([0, 255, 1, 2])), false);
  const textThenBinary = new Uint8Array([...new TextEncoder().encode('header '.repeat(1200)), 255]);
  assert.equal(isLikelyTextBytes(textThenBinary), false);
});

test('extensionless and dotfile text opens directly, not via binary preview', () => {
  assert.equal(isTextPath('Dockerfile'), true);
  assert.equal(isTextPath('apps/api/Dockerfile.prod'), true);
  assert.equal(isTextPath('LICENSE'), true);
  assert.equal(isTextPath('.gitignore'), true);
  assert.equal(isTextPath('Makefile'), true);
  assert.equal(isTextPath('assets/model.bin'), false);
});
