import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('commerce has one canonical Merch and media-kit implementation', () => {
  const hasFiles = (directory) => fs.existsSync(directory)
    && fs.readdirSync(directory, { withFileTypes: true }).some((entry) =>
      entry.isFile() || entry.isSymbolicLink() || (entry.isDirectory() && hasFiles(path.join(directory, entry.name))));
  const absentOrEmpty = (relative) => !hasFiles(path.join(root, relative));
  assert.equal(absentOrEmpty('apps/ecommerce-cms-agentsam/packages/agentsam-merch'), true);
  assert.equal(absentOrEmpty('apps/ecommerce-cms-agentsam/packages/media-kit'), true);
  const source = fs.readdirSync(path.join(root, 'apps/ecommerce-cms-agentsam'), { recursive: true })
    .filter((file) => /\.(?:js|mjs|ts|tsx)$/.test(file) && !/(^|\/)tests\//.test(String(file)))
    .map((file) => String(file));
  for (const file of source) {
    const body = read(path.join('apps/ecommerce-cms-agentsam', file));
    assert.doesNotMatch(body, /packages\/(?:agentsam-merch|media-kit)\//, `${file} still imports a deleted duplicate`);
  }
  assert.match(read('packages/agentsam-merch/src/index.js'), /product-spine/);
  assert.match(read('apps/ecommerce-cms-agentsam/shared/media-kit/src/index.js'), /providers/);
});

test('CMS Completeful is a host adapter over the provider-owned HTTP client', () => {
  const source = read('packages/agentsam-cms/src/completeful-client.js');
  assert.match(source, /agentsam-provider-completeful/);
  assert.match(source, /createCompletefulClient/);
  assert.doesNotMatch(source, /fetch\(/);
  assert.doesNotMatch(source, /new URL\(/);
});

test('Vault migration stores wrapped or external references, never raw key material', () => {
  const migration = read('migrations/d1/0042_vault_key_management.sql');
  assert.match(migration, /custody_mode IN \('provider_managed','byok','hyok','xks','hsm'\)/);
  assert.match(migration, /wrapped_material TEXT/);
  assert.match(migration, /external_ref TEXT/);
  assert.doesNotMatch(migration, /plaintext|raw_key|secret_value/i);
  assert.match(read('packages/agentsam-vault/src/key-management.js'), /HYOK|XKS|HSM|external custody/i);
});

test('RC remains independently installable', () => {
  const manifest = JSON.parse(read('packages/agentsam-rc/package.json'));
  assert.equal(manifest.dependencies?.['@inneranimalmedia/agentsam-sdk'], undefined);
  assert.equal(manifest.dependencies?.go, undefined);
  assert.equal(manifest.scripts.prepack, 'node scripts/prepare-package.mjs');
});
