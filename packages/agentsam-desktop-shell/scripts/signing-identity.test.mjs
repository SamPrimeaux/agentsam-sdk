import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveSigningIdentity, describeSigning } from './signing-identity.mjs';

const HASH = 'A'.repeat(40);
const listing = `  1) ${HASH} "Apple Development: someone@example.test (TEAM123456)"\n     1 valid identities found\n`;
const keychain = stdout => () => ({ status: 0, stdout });

test('explicit APPLE_SIGNING_IDENTITY always wins and never touches the keychain', () => {
  const got = resolveSigningIdentity({ env: { APPLE_SIGNING_IDENTITY: 'Developer ID Application: X' }, platform: 'darwin', run: () => assert.fail('keychain queried') });
  assert.deepEqual(got, { identity: 'Developer ID Application: X', source: 'env' });
});
test('discovers a keychain identity and returns its hash, not the email-bearing name', () => {
  const got = resolveSigningIdentity({ env: {}, platform: 'darwin', run: keychain(listing) });
  assert.deepEqual(got, { identity: HASH, source: 'keychain' });
  assert.ok(!describeSigning(got).includes('example.test'));
});
test('no identity, a failing keychain, or a non-mac host falls back to ad-hoc and says so', () => {
  assert.equal(resolveSigningIdentity({ env: {}, platform: 'darwin', run: keychain('     0 valid identities found\n') }).source, 'ad_hoc');
  assert.equal(resolveSigningIdentity({ env: {}, platform: 'darwin', run: () => ({ status: 1, stdout: '' }) }).identity, '-');
  assert.equal(resolveSigningIdentity({ env: {}, platform: 'linux', run: () => assert.fail('keychain queried') }).identity, '-');
  assert.match(describeSigning({ identity: '-', source: 'ad_hoc' }), /ad-hoc.*reset on every rebuild/);
});
test('release gate stays strict: only the explicit local script drops updater artifacts', async () => {
  const pkg = JSON.parse((await import('node:fs')).readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(!pkg.scripts['bundle:app'].includes('createUpdaterArtifacts'));
  assert.ok(!pkg.scripts.bundle.includes('createUpdaterArtifacts'));
  assert.match(pkg.scripts['bundle:app:local'], /createUpdaterArtifacts.*false/);
});
