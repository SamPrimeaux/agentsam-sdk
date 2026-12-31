import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = name => readFileSync(path.join(root, name), 'utf8');

test('repository instruction entry points remain concise and references resolve', () => {
  const runtime = read('AGENTSAM.md');
  const rules = read('.agentsamrules');
  assert.ok(Buffer.byteLength(runtime + rules) <= 6000, 'scope detailed guidance instead of growing the always-loaded files');
  for (const source of [runtime, rules]) {
    for (const match of source.matchAll(/\]\((docs\/[^)#]+)(?:#[^)]*)?\)/g)) {
      assert.ok(existsSync(path.join(root, match[1])), 'missing canonical doc: ' + match[1]);
    }
  }
  assert.equal(read('AGENTS.md'), read('CLAUDE.md'), 'compatibility shims must not drift');
});

test('normal lifecycle hooks avoid repository-wide delivery maintenance and duplicate Merkle snapshots', () => {
  const config = JSON.parse(read('.agentsam/hooks.json'));
  const entries = Object.values(config.hooks).flat();
  assert.ok(!entries.some(h => h.adapter === 'delivery-closure'));
  assert.ok(!config.adapters['delivery-closure']);
  assert.equal(entries.filter(h => h.adapter === 'merkle-checkpoint').length, 1);
  assert.ok(config.hooks.session_end.some(h => h.adapter === 'merkle-checkpoint'));
  assert.ok(config.hooks.agent_stop.some(h => h.id === 'unfinished-work-notice'));
  assert.ok(config.hooks.agent_stop.some(h => h.id === 'ci-diff-check'));
});

test('engineering review links to real canonical owners rather than accumulating a second architecture contract', () => {
  const standard = read('docs/standards/SDK_ENGINEERING.md');
  assert.ok(Buffer.byteLength(standard) <= 8000, 'keep scoped review concise');
  assert.match(standard, /Sections 1–4 are hard release blockers/);
  for (const match of standard.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    if (match[1].startsWith('https://')) continue;
    assert.ok(existsSync(path.resolve(root, 'docs/standards', match[1])), 'missing canonical reference: ' + match[1]);
  }
});
