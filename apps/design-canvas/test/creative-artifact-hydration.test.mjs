import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeHydratedArtifacts } from '../src/creative-artifact-hydration.mjs';

test('late hydration appends missing saved artifacts without replacing mounted edits', () => {
  const edited = { id: 'canvas-a', title: 'Current in-memory edit' };
  const incoming = [
    { id: 'canvas-a', title: 'Older server snapshot' },
    { id: 'canvas-b', title: 'Saved document' },
  ];
  const merged = mergeHydratedArtifacts([edited], incoming);
  assert.equal(merged.length, 2);
  assert.equal(merged[0], edited);
  assert.equal(merged[0].title, 'Current in-memory edit');
  assert.equal(merged[1].title, 'Saved document');
});

test('late hydration returns the same array when it adds nothing', () => {
  const current = [{ id: 'canvas-a', title: 'Already mounted' }];
  assert.equal(mergeHydratedArtifacts(current, [{ id: 'canvas-a', title: 'Stale' }]), current);
});
