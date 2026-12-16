import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryWorkspace } from '../dist/workspace/memory.js';

test('opens an imported file with no host, daemon or permission', async () => {
  const ws = createMemoryWorkspace([{ path: 'notes/a.ts', content: 'const a = 1;\n' }]);
  const file = await ws.read('notes/a.ts');
  assert.equal(file.content, 'const a = 1;\n');
  assert.ok(file.version);
  assert.deepEqual((await ws.list('.')).map(e => [e.path, e.kind]), [['notes', 'folder']]);
  assert.deepEqual((await ws.list('notes')).map(e => e.path), ['notes/a.ts']);
});

test('write enforces version and returns a conflict with current file', async () => {
  const ws = createMemoryWorkspace([{ path: 'a.txt', content: 'one' }]);
  const first = await ws.read('a.txt');
  const saved = await ws.write('a.txt', 'two', first.version);
  assert.equal(saved.ok, true);
  const stale = await ws.write('a.txt', 'three', first.version);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'version_conflict');
  assert.equal(stale.current.content, 'two');
});

test('create, rename, delete and search work', async () => {
  const ws = createMemoryWorkspace();
  await ws.create('x/new.md', 'file');
  await ws.write('x/new.md', 'hello Needle', (await ws.read('x/new.md')).version);
  assert.equal((await ws.search('needle'))[0].path, 'x/new.md');
  await ws.rename('x/new.md', 'x/renamed.md');
  await assert.rejects(ws.read('x/new.md'));
  await ws.delete('x/renamed.md');
  await assert.rejects(ws.read('x/renamed.md'));
});
