import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { getSkill, loadSkill } from '../../src/skills/catalog.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import { resolveExecutionSkill } from '../../src/skills/runtime.js';
import { createUserSkill } from '../../src/skills/local-store.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'geaux-skill-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test('Geaux is a packaged, discoverable portable skill with source-backed reference library', () => {
  const skill = getSkill('geaux');
  assert.equal(skill.id, 'agentsam-geaux');
  const full = loadSkill('geaux', { references: true });
  assert.match(full.instructions, /Principal Systems Engineer and Chief Technical Maintainer/);
  assert.match(full.instructions, /account\.tools\.discover/);
  assert.equal(full.references.length, 59);
  assert.match(full.references.find(ref => ref.path.endsWith("software-verification-and-validation.md")).content, /Distribution integrity/);
  assert.ok(full.references.every(ref => ref.content.length > 1000));
  assert.ok(full.instructions.length < 3200);
  assert.match(full.instructions, /executive-skill-index/);
  assert.match(full.references.find(ref=>ref.path.endsWith("unit-economics.md")).content, /Break-even volume/);
  assert.match(full.references.find(ref => ref.path.endsWith("engineering-delegation.md")).content, /handoff/i);
  assert.match(full.references.find(ref => ref.path.endsWith('research-and-reading.md')).content, /MSc thesis/);
  assert.match(full.references.find(ref => ref.path.endsWith('maintainer-and-evaluation.md')).content, /G-12 Authorization/);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('skills/agentsam-geaux'));
});

test('explicit execution skill resolves actual content and checksum through the existing runtime', async t => {
  const registry = new SkillRegistry({ home: fixture(t) });
  for (const selector of ['geaux', '/geaux', 'agentsam-geaux']) {
    const selected = await resolveExecutionSkill(selector, registry);
    assert.equal(selected.instructions, loadSkill('geaux').instructions);
    assert.equal(selected.receipt.skillId, 'agentsam-geaux');
    assert.equal(selected.receipt.source, 'builtin');
    assert.equal(selected.receipt.checksum, 'sha256:' + createHash('sha256').update(selected.instructions).digest('hex'));
  }
  const manifest = registry.getById('agentsam-geaux').manifest;
  assert.deepEqual(manifest.execution.tools, []);
  assert.deepEqual(manifest.execution.operations, []);
  assert.deepEqual(manifest.execution.capabilities, []);
});

test('a user-curated skill is selected in its home without creating a new runtime or changing builtins', async t => {
  const home = fixture(t);
  const separateHome = fixture(t);
  const created = createUserSkill('agentsam-geaux', { home, trigger: '/geaux' });
  fs.writeFileSync(path.join(created.root, 'SKILL.md'), 'My curated engineering playbook.');
  const curated = await resolveExecutionSkill('geaux', new SkillRegistry({ home }));
  assert.equal(curated.instructions, 'My curated engineering playbook.');
  assert.equal(curated.receipt.source, 'user');
  const original = await resolveExecutionSkill('geaux', new SkillRegistry({ home: separateHome }));
  assert.equal(original.receipt.source, 'builtin');
  assert.notEqual(curated.receipt.checksum, original.receipt.checksum);
});

test('unknown and unavailable skill selections fail rather than silently running generic agent', async t => {
  const home = fixture(t);
  const registry = new SkillRegistry({ home });
  await assert.rejects(resolveExecutionSkill('definitely-unknown-skill', registry), /unknown_or_unbound_execution_skill/);
  const created = createUserSkill('broken-geaux', { home });
  fs.unlinkSync(path.join(created.root, 'SKILL.md'));
  await assert.rejects(resolveExecutionSkill('broken-geaux', registry), /execution_skill_unavailable/);
});
