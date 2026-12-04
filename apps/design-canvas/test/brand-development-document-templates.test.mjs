import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../templates/creative/design-canvas/documents/brand-development');
const migrationPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../local-studio/backend/migrations/1429_brand_development_document_templates.sql');
const expected = [
  ['vision-statement', 'tpl_bd_vision_statement_v1', 'Vision Statement', 'brand.vision'],
  ['mission-statement', 'tpl_bd_mission_statement_v1', 'Mission Statement', 'brand.mission'],
  ['brand-strategy', 'tpl_bd_brand_strategy_v1', 'Brand Strategy', 'brand.strategy'],
  ['brand-positioning', 'tpl_bd_brand_positioning_v1', 'Brand Positioning', 'brand.positioning'],
  ['brand-story', 'tpl_bd_brand_story_v1', 'Brand Story', 'brand.story'],
  ['brand-messaging', 'tpl_bd_brand_messaging_v1', 'Brand Messaging & Verbal Identity', 'brand.messaging'],
  ['creative-direction', 'tpl_bd_creative_direction_v1', 'Creative Direction', 'brand.creative_direction'],
  ['marketing-plan', 'tpl_bd_marketing_plan_v1', 'Marketing Plan', 'brand.marketing_plan'],
  ['brand-guidelines', 'tpl_bd_brand_guidelines_v1', 'Brand Guidelines & Style Guide', 'brand.guidelines'],
];

test('Brand Development pack contains nine distinct editable document scaffolds', async () => {
  const migration = await readFile(migrationPath, 'utf8');
  assert.match(migration, /INSERT INTO studio_templates/);
  assert.match(migration, /document_template/);
  assert.match(migration, /design-canvas\.document/);
  assert.match(migration, /r2_platform_theme_store/);
  assert.match(migration, /brand-development/);
  assert.doesNotMatch(migration, /CREATE TABLE|agentsam_artifacts/);
  assert.equal((migration.match(/\('tpl_bd_/g) || []).length, 9);

  for (const [slug, id, title, profileKey] of expected) {
    const file = path.join(root, slug, 'v1', 'document.json');
    const raw = await readFile(file, 'utf8');
    const payload = JSON.parse(raw);
    assert.equal(payload.type, 'document', `${title} payload type`);
    assert.equal(payload.data.title, title, `${title} payload title`);
    assert.ok(payload.data.subtitle.length > 20, `${title} subtitle`);
    assert.ok(payload.data.blocks.length >= 30, `${title} has a substantive structure`);
    const ids = payload.data.blocks.map(block => block.id);
    assert.equal(new Set(ids).size, ids.length, `${title} block ids are unique`);
    assert.ok(payload.data.blocks.some(block => block.type === 'callout'), `${title} has a drafting guardrail`);
    assert.ok(payload.data.blocks.filter(block => block.type === 'heading').length >= 10, `${title} has distinct sections`);
    for (const block of payload.data.blocks) {
      assert.ok(['heading', 'paragraph', 'bullet_list', 'callout', 'divider'].includes(block.type), `${title} uses supported editor block ${block.type}`);
    }
    const hash = createHash('sha256').update(raw, 'utf8').digest('hex');
    assert.ok(migration.includes(id), `${title} is registered in the catalog migration`);
    assert.ok(migration.includes(hash), `${title} payload hash matches the catalog migration`);
    assert.ok(migration.includes(`\"key\":\"${profileKey}\"`), `${title} has a document profile`);
  }
});

test('Brand Development dependency chain stays explicit and evidence-led', async () => {
  const migration = await readFile(migrationPath, 'utf8');
  for (const key of [
    'brand.vision', 'brand.mission', 'brand.strategy', 'brand.positioning', 'brand.story',
    'brand.messaging', 'brand.creative_direction', 'brand.marketing_plan', 'brand.guidelines',
  ]) assert.ok(migration.includes(key), `missing profile ${key}`);
  assert.ok(migration.includes('"research_policy":"required"'));
  assert.ok(migration.includes('"approval_required":true'));
  assert.ok(migration.includes('Never invent HEX, RGB, CMYK, font, logo-clear-space or minimum-size values.'));
});

test('Brand Development starters remain standalone until integrations are approved', async () => {
  const editors = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/components/StructuredEditors.tsx'), 'utf8');
  assert.match(editors, /Do not automatically hydrate brand context/);
  assert.match(editors, /Suggested sequence \(not linked or enforced\)/);
  assert.doesNotMatch(editors, /Before drafting, retrieve existing approved brand context/);
});
