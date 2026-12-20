import assert from 'node:assert/strict';
import test from 'node:test';
import { checkInternalDependencies, internalDependencies } from '../../scripts/check-internal-dependency-availability.mjs';

const manifest = { name: 'x', dependencies: { '@inneranimalmedia/primetech-procedures': '2.6.22', '@inneranimalmedia/local': 'workspace:*', lodash: '1.0.0' } };

test('only registry-resolvable internal dependencies are checked', () => {
  assert.deepEqual(internalDependencies(manifest).map((d) => d.name), ['@inneranimalmedia/primetech-procedures']);
});
test('an unpublished exact pin fails the gate; allow-list and published pins pass', () => {
  assert.equal(checkInternalDependencies(manifest, { view: () => ({ ok: false, versions: [] }) })[0].reason, 'version_not_published');
  assert.equal(checkInternalDependencies(manifest, { view: () => ({ ok: true, versions: ['2.6.22'] }) }).length, 0);
  assert.equal(checkInternalDependencies(manifest, { allow: ['@inneranimalmedia/primetech-procedures@2.6.22'], view: () => ({ ok: false }) }).length, 0);
});
test('registry outage is a failure, never a silent pass', () => {
  assert.equal(checkInternalDependencies(manifest, { view: () => ({ ok: false, transport: true, detail: 'ENOTFOUND' }) })[0].reason, 'registry_unreachable');
});
