import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../', import.meta.url));
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collection-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'public/sources/existing', 'src']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const file of ['import-artboards.mjs', 'import-project-collection.mjs', 'generate-documents.mjs']) fs.copyFileSync(path.join(app, 'scripts', file), path.join(root, 'scripts', file));
  fs.writeFileSync(path.join(root, 'public/sources/existing/Original.html'), '<p>Keep me</p>');
  fs.writeFileSync(path.join(root, 'public/sources/manifest.json'), JSON.stringify({ sets: ['existing'], boards: [{ id: 'existing:Original.html', family: 'existing', filename: 'Original.html' }] }));
  const archive = path.join(root, 'project.zip');
  const entries = { 'One.dc.html': '<p>Editable source</p>', '_runtime/support.js': '// local runtime', 'ds/theme/tokens.json': '{"accent":"editable"}', 'canvas.json': JSON.stringify({ pages: [{ id: 'mobile', name: 'Mobile' }], artboards: [{ file: 'One.dc.html', title: 'One', page: 'mobile', w: 375, h: 812, x: 50, y: 25 }], annotations: [{ text: 'Preserved note' }] }) };
  const zip = files => execFileSync('python3', ['-c', 'import json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w") as z:\n for name,body in json.loads(sys.argv[2]).items():z.writestr(name,body)', archive, JSON.stringify(files)]);
  zip(entries);
  const run = (...extra) => spawnSync(process.execPath, [path.join(root, 'scripts/import-artboards.mjs'), archive, '--collection', 'test-project', '--title', 'Project', ...extra], { encoding: 'utf8' });
  return { root, archive, entries, zip, run, manifest: () => JSON.parse(fs.readFileSync(path.join(root, 'public/sources/manifest.json'))) };
}
test('project import preserves structure, dimensions, source bytes and existing records; repeat is idempotent', t => {
  const f = fixture(t); const first = f.run(); assert.equal(first.status, 0, first.stderr);
  const board = f.manifest().boards[1]; assert.equal(board.category, 'Project / Mobile'); assert.equal(board.width, 375); assert.equal(board.x, 50);
  for (const [name, body] of Object.entries(f.entries)) assert.equal(fs.readFileSync(path.join(f.root, 'public/sources/test-project', name), 'utf8'), body);
  assert.equal(fs.readFileSync(path.join(f.root, 'public/sources/existing/Original.html'), 'utf8'), '<p>Keep me</p>');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'src/source-documents.generated.json')))['test-project/One.dc.html'], f.entries['One.dc.html']);
  const before = f.manifest(); const repeated = f.run(); assert.equal(repeated.status, 0, repeated.stderr); assert.match(repeated.stdout, /unchanged/); assert.deepEqual(f.manifest(), before);
});
test('dry run makes no changes; a changed collection cannot overwrite a prior import', t => {
  const f = fixture(t); assert.equal(f.run('--dry-run').status, 0); assert.equal(f.manifest().boards.length, 1); assert.equal(fs.existsSync(path.join(f.root, 'public/sources/test-project')), false);
  assert.equal(f.run().status, 0); f.zip({ ...f.entries, 'One.dc.html': '<p>Replaced</p>' });
  const result = f.run(); assert.notEqual(result.status, 0); assert.match(result.stderr, /different content/);
  assert.equal(fs.readFileSync(path.join(f.root, 'public/sources/test-project/One.dc.html'), 'utf8'), f.entries['One.dc.html']);
});
test('unsafe archive paths and invalid project dimensions fail before registration', t => {
  const f = fixture(t); f.zip({ ...f.entries, '../escaped.txt': 'no' }); assert.notEqual(f.run().status, 0); assert.equal(f.manifest().boards.length, 1);
  assert.equal(fs.existsSync(path.join(f.root, 'escaped.txt')), false);
  const project = JSON.parse(f.entries['canvas.json']); project.artboards[0].w = -1; f.zip({ ...f.entries, 'canvas.json': JSON.stringify(project) }); assert.notEqual(f.run().status, 0); assert.equal(f.manifest().boards.length, 1);
});
