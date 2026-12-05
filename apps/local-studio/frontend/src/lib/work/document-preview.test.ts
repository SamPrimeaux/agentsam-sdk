import test from 'node:test';
import assert from 'node:assert/strict';
import { documentPreviewFormat, isCompactPreviewKind } from './document-preview.ts';

test('generated Markdown and plain text use the reader, not the file editor', () => {
  assert.equal(documentPreviewFormat('Audit.MD', 'application/octet-stream'), 'markdown');
  assert.equal(documentPreviewFormat('README', 'Text/Markdown; charset=utf-8'), 'markdown');
  assert.equal(documentPreviewFormat('notes.txt', 'text/plain'), 'text');
  assert.equal(documentPreviewFormat('log', 'text/plain'), 'text');
});

test('source code, HTML and binary assets keep the existing file path', () => {
  for (const [name, mime] of [['page.html', 'text/html'], ['model.glb', 'model/gltf-binary'],
    ['module.ts', 'text/typescript'], ['report.pdf', 'application/pdf'], ['data.csv', 'text/csv']]) {
    assert.equal(documentPreviewFormat(name, mime), null);
  }
});

test('compact navigation only preserves fullscreen-capable preview tabs', () => {
  assert.equal(isCompactPreviewKind('companion'), true);
  assert.equal(isCompactPreviewKind('document-preview'), true);
  assert.equal(isCompactPreviewKind('files'), false);
  assert.equal(isCompactPreviewKind('terminal'), false);
  assert.equal(isCompactPreviewKind(undefined), false);
});
