import test from 'node:test';
import assert from 'node:assert/strict';
import catalog from '@inneranimalmedia/agentsam-contracts/source-types/catalog' with { type: 'json' };
import { SOURCE_TYPES, sourceLanguageIdForExtension, sourceTypeForPath, isAstSourceExtension } from '../src/source-types.js';

const formats = new Map(catalog.formats.map((format) => [format.id, format]));

test('every repository source type takes all of its extensions from the v2 catalog', () => {
  for (const type of SOURCE_TYPES) {
    assert.deepEqual([...type.extensions], type.formats.flatMap((id) => formats.get(id).extensions), type.id);
  }
});

test('no extension is claimed by two repository source types', () => {
  const all = SOURCE_TYPES.flatMap((type) => type.extensions);
  assert.equal(new Set(all).size, all.length);
});

test('stored language ids stay stable', () => {
  const expected = {
    '.js': 'javascript', '.ts': 'typescript', '.d.ts': 'typescript', '.mts': 'typescript', '.py': 'python',
    '.pyi': 'python', '.h': 'c', '.hpp': 'cpp', '.scss': 'css', '.md': 'markdown', '.txt': 'text', '.sh': 'shell',
  };
  for (const [extension, id] of Object.entries(expected)) assert.equal(sourceLanguageIdForExtension(extension), id, extension);
  assert.equal(sourceTypeForPath('types/index.d.ts').id, 'typescript');
  assert.equal(isAstSourceExtension('.cts'), true);
});
