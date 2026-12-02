import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../../../', import.meta.url);
const read = relative => readFile(new URL(relative, root), 'utf8');

const [library, unified, route, stage, app] = await Promise.all([
  read('apps/local-studio/frontend/src/components/media/TemplateLibraryPage.tsx'),
  read('apps/local-studio/frontend/src/components/media/UnifiedLibraryPage.tsx'),
  read('apps/local-studio/frontend/src/routes/(apps)/admin/library.tsx'),
  read('apps/local-studio/frontend/src/components/workbench/creative-workspace-stage.tsx'),
  read('apps/design-canvas/src/DesignCanvasApp.tsx'),
]);

test('Library exposes the canonical studio_templates catalog without adding a route', () => {
  assert.match(library, /\/api\/work\/cad\/catalog\?app=design-canvas/);
  assert.match(library, /item\.pack === 'SaaS Founder Starter Kit'/);
  assert.match(library, /payloadUrl/);
  assert.match(unified, /<TemplateLibraryPage \/>/);
  assert.match(unified, /Templates/);
  assert.match(route, /section === 'templates'/);
  assert.match(route, /createFileRoute\('\/\(apps\)\/admin\/library'\)/);
});

test('Use template opens the existing Canvas route and creates an editable copy', () => {
  assert.match(library, /navigate\(\{ to: '\/admin\/canvas', search: \{ template: template\.id \}/);
  assert.match(stage, /params\.get\("template"\)/);
  assert.match(stage, /initialTemplateId=\{initialTemplateId\}/);
  assert.match(app, /initialTemplateHandled/);
  assert.match(app, /!initialTemplateId \|\| !templatesLoaded \|\| !remoteReady/);
  assert.match(app, /void applyStudioTemplate\(template\)/);
});
