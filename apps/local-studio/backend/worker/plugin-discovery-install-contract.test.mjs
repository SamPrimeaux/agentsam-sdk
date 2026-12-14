import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('./plugin-discovery.js', import.meta.url), 'utf8');
const start = source.indexOf('export async function installFromCatalog');
const end = source.indexOf('export async function removeCatalogInstallation', start);
const install = source.slice(start, end);
const projectionStart = source.indexOf('export function projectPlatformPluginDefinitions');
const projectionEnd = source.indexOf('export async function listCatalogForAccount', projectionStart);
const projection = source.slice(projectionStart, projectionEnd);
const catalog = source.slice(projectionEnd);

test('catalog install eligibility follows Settings visibility, not composer visibility', () => {
  assert.match(install, /AND settings_visible=1/);
  assert.doesNotMatch(install, /composer_visible=1/);
});

test('catalog installation preserves catalog surface visibility instead of promoting hidden plugins into the composer', () => {
  assert.match(install, /composer_visible:Number\(definition\.composer_visible\)===1/);
  assert.match(install, /composerVisible:Number\(definition\.composer_visible\)===1/);
  assert.doesNotMatch(install, /composer_visible:true|composerVisible:true/);
});

test('disabled catalog installations retain their real setup state instead of appearing uninstalled', () => {
  assert.match(catalog, /MAX\(i\.setup_status\) AS fallback_setup_status/);
  assert.match(projection, /setupStatus:row\.setup_status\|\|row\.fallback_setup_status\|\|\(installedCount>0\?'unconfigured':'not_installed'\)/);
});
