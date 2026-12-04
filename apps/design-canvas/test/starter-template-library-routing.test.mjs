import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../../../', import.meta.url);
const read = relative => readFile(new URL(relative, root), 'utf8');

const [library, unified, canvasRoute, stage, app, browser, migration] = await Promise.all([
  read('apps/local-studio/frontend/src/routes/(apps)/admin/library.tsx'),
  read('apps/local-studio/frontend/src/components/media/UnifiedLibraryPage.tsx'),
  read('apps/local-studio/frontend/src/routes/(apps)/admin/canvas.tsx'),
  read('apps/local-studio/frontend/src/components/workbench/creative-workspace-stage.tsx'),
  read('apps/design-canvas/src/DesignCanvasApp.tsx'),
  read('apps/design-canvas/src/components/TemplateBrowserDialog.tsx'),
  read('apps/local-studio/backend/migrations/1415_saas_founder_starter_kit_templates.sql'),
]);

test('Library Templates opens the existing PrimeTech gallery instead of a duplicate catalog', () => {
  assert.match(library, /Navigate to="\/admin\/canvas" search=\{\{ workspace: 'creative', view: 'templates' \}\}/);
  assert.match(unified, /to: '\/admin\/canvas', search: \{ workspace: 'creative', view: 'templates' \}/);
  assert.doesNotMatch(unified, /TemplateLibraryPage/);
});

test('The canonical gallery can be opened directly and keeps its original browsing categories', () => {
  assert.match(canvasRoute, /view\?: "workflows" \| "automations" \| "templates"/);
  assert.match(stage, /view === "templates"/);
  assert.match(stage, /initialRoute=\{initialRoute\}/);
  assert.match(app, /initialRoute === 'automations' \|\| initialRoute === 'templates'/);
  for (const category of ['for-you', 'design', 'pages', 'documents', 'slides', 'sheets', 'images', 'code', 'automations']) {
    assert.ok(browser.includes("'" + category + "'") || browser.includes('"' + category + '"'), `missing gallery category ${category}`);
  }
});

test('Template packs remain catalog-driven and are grouped generically in the gallery', () => {
  assert.match(migration, /SaaS Founder Starter Kit/);
  assert.match(migration, /saas-founder-starter-kit/);
  assert.match(browser, /pack\?: string \| null/);
  assert.match(browser, /const packs = new Map/);
  assert.match(browser, /item\.pack\?\.trim\(\)/);
  assert.match(browser, /item\.packSlug/);
  assert.match(app, /\/api\/work\/cad\/catalog\?app=design-canvas/);
});

test('Selecting a gallery template still opens the existing Canvas route as an editable copy', () => {
  assert.match(stage, /params\.get\("template"\)/);
  assert.match(stage, /initialTemplateId=\{initialTemplateId\}/);
  assert.match(app, /initialTemplateHandled/);
  assert.match(app, /!initialTemplateId \|\| !templatesLoaded \|\| !remoteReady/);
  assert.match(app, /void applyStudioTemplate\(template\)/);
});
