import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { briefSource, extractCopy, listSources, readSource } from '../bin/design-sources.mjs';

const root = new URL('../public/sources', import.meta.url).pathname;
const bin = new URL('../bin/agentsam-design-canvas.mjs', import.meta.url).pathname;

test('every packaged design can be listed and read, byte for byte', async () => {
  const all = await listSources({}, root);
  const manifest = JSON.parse(await readFile(root + '/manifest.json', 'utf8'));
  assert.equal(all.length, manifest.boards.length);
  const plan = (await listSources({ query: 'choose a plan', family: 'onboarding' }, root))[0];
  assert.equal(plan.id, 'onboarding:Main.dc.html');
  const { html, sha256 } = await readSource(plan.id, root);
  assert.equal(html, await readFile(root + '/onboarding/Main.dc.html', 'utf8'));
  assert.equal(sha256, createHash('sha256').update(html).digest('hex'));
  assert.equal((await readSource('onboarding/Main.dc.html', root)).board.id, plan.id, 'file path works as well as id');
});

test('a brief carries the copy, colours and provenance an agent needs to rebuild the design', async () => {
  const brief = await briefSource('onboarding:Main.dc.html', root);
  assert.equal(brief.schema, 'agentsam.design-brief.v1');
  assert.equal(brief.source.ref, 'design-canvas:onboarding/Main.dc.html');
  assert.match(brief.source.sha256, /^[0-9a-f]{64}$/);
  const text = brief.copy.map((entry) => entry.text);
  for (const expected of ['Choose your plan', 'Solo', '$29', 'Try Team']) assert.ok(text.includes(expected), expected);
  assert.ok(brief.colours.length > 3 && brief.colours.every((c) => c.uses >= 1));
  assert.ok(!JSON.stringify(brief).includes('<script'), 'markup noise stays out of the brief');
});

test('copy extraction ignores scripts, styles and svg and keeps reading order', () => {
  const copy = extractCopy('<style>h1{color:red}</style><h1>Hello <b>there</b></h1><svg><text>icon</text></svg><script>var x="no"</script><p>Second</p>');
  assert.deepEqual(copy.map((c) => c.text), ['Hello', 'there', 'Second']);
});

test('an unknown design is a clear error, and the CLI exits non-zero', () => {
  const run = spawnSync(process.execPath, [bin, 'sources', 'brief', 'nope:Missing.html'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /No design source matches "nope:Missing\.html"/);
  const ok = spawnSync(process.execPath, [bin, 'sources', 'list', '--query', 'choose a plan'], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.ok(JSON.parse(ok.stdout).length >= 1);
});
