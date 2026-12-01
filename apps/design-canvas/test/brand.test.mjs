import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const model = readFileSync(new URL('../frontend/src/brand-model.ts', import.meta.url), 'utf8');
const app = readFileSync(new URL('../frontend/src/BrandCanvasApp.tsx', import.meta.url), 'utf8');
const host = readFileSync(new URL('../frontend/src/DesignCanvasApp.tsx', import.meta.url), 'utf8');
test('brand model exports the contract the canvas uses', () => {
  for (const name of ['newBrand', 'normalizeBrands', 'readBrands', 'writeBrands', 'brandCss', 'contrast', 'onColor', 'BRAND_EXPORT_SCHEMA']) assert.match(model, new RegExp('export (const|function) ' + name));
});
test('brand canvas covers every section of the design-system sheet', () => {
  for (const t of ['Colors', 'Typography', 'Buttons', 'Inputs', 'Icons', 'Components', 'Spacing', 'Breakpoints and grid', 'Shape and depth']) assert.ok(app.includes('title="' + t + '"'), t);
});
test('brand canvas is reachable from the Design home and Create menu', () => {
  assert.match(host, /route === 'brands'/);
  assert.match(host, /dcx-create-tile brand/);
  assert.match(host, /label="Brand"/);
});
