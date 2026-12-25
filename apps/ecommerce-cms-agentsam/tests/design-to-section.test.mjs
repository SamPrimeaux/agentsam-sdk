import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { GENERATED_SECTION_CONTRACT, inspectGeneratedSection, materializeGeneratedStatic } from '../backend/cms/generated-section.mjs';

const fixturePath = new URL('./fixtures/pricing-plans-from-design.section.json', import.meta.url).pathname;
const record = () => JSON.parse(readFileSync(fixturePath, 'utf8'));
const withCode = (patch) => { const r = record(); Object.assign(r.canonical, patch(r.canonical)); return r; };

// The record was authored from `design-canvas sources brief onboarding:Main.dc.html`.
test('a section authored from a design brief passes the CMS acceptance check and places as a static artifact', () => {
  const checked = inspectGeneratedSection(record(), 'preview-section');
  assert.equal(checked.ok, true, checked.error);
  assert.equal(checked.type, 'pricing-plans');
  assert.ok(Object.keys(checked.fields).length >= 12, 'copy, prices and colours are editable settings');
  assert.match(record().provenance.source_ref, /^design-canvas:onboarding\/Main\.dc\.html$/);

  const placed = materializeGeneratedStatic(record(), { instanceId: 'cmsps_demo_123', sectionKey: 'pricing-plans-1' });
  assert.match(placed.html, /data-cms="pricing-plans-1\.heading"/, 'content bindings are addressed by section key');
  assert.doesNotMatch(placed.html + placed.css, /__UID__/, 'the UID token is fully resolved');
  assert.match(placed.css, /--agentsam-gen-[\w-]+-setting-background:\s*#ffffff/, 'visual settings become scoped CSS variables');
});

test('the things a raw design export contains are rejected, with a reason an agent can act on', () => {
  const cases = [
    ['inline style', (c) => ({ html: c.html.replace('<h2 ', '<h2 style="color:red" ') }), /Unsupported HTML attribute: style|Unsafe generated markup/],
    ['script', (c) => ({ js: 'alert(1)' }), /script-free/],
    ['media query', (c) => ({ css: c.css + '@media (max-width:600px){}' }), /Unsupported or unsafe generated CSS/],
    ['external link', (c) => ({ html: c.html.replace('href="/signup"', 'href="https://example.com"') }), /External media\/links are not allowed/],
    ['unlisted tag', (c) => ({ html: c.html.replace('<header', '<button').replace('</header>', '</button>') }), /Unsupported generated HTML element: button/],
    ['un-namespaced class', (c) => ({ html: c.html.replace('class="__UID__-head"', 'class="head"') }), /class missing namespace: head/],
  ];
  for (const [name, patch, pattern] of cases) {
    const checked = inspectGeneratedSection(withCode(patch), 'preview-section');
    assert.equal(checked.ok, undefined, name + ' must not be accepted');
    assert.match(checked.error, pattern, name);
  }
});

test('the contract an agent reads comes from the acceptance code, not a copy', () => {
  assert.ok(GENERATED_SECTION_CONTRACT.tags.includes('section') && !GENERATED_SECTION_CONTRACT.tags.includes('button'));
  assert.ok(GENERATED_SECTION_CONTRACT.settingTypes.includes('color'));
  assert.ok(GENERATED_SECTION_CONTRACT.rules.some((rule) => /__UID__-card/.test(rule)));
  const printed = JSON.parse(execFileSync(process.execPath, [new URL('../bin/section.mjs', import.meta.url).pathname, 'contract'], { encoding: 'utf8' }));
  assert.deepEqual(printed.tags, GENERATED_SECTION_CONTRACT.tags);
});

test('section check exits 0 for a good record and 1 with the reason for a bad one', () => {
  const bin = new URL('../bin/section.mjs', import.meta.url).pathname;
  const good = spawnSync(process.execPath, [bin, 'check', fixturePath], { encoding: 'utf8' });
  assert.equal(good.status, 0);
  assert.equal(JSON.parse(good.stdout).ok, true);
  const bad = spawnSync(process.execPath, [bin, 'check', new URL('./fixtures/pricing-plans-from-design.section.json', import.meta.url).pathname.replace('.section.json', '.missing.json')], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
});
