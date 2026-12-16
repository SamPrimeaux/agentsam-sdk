import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';

const read = (p) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), 'utf8'));
const identity = read('../package.json');
const root = read('../../../package.json');

test('a packed install can reach the schema runner, manifest and every OAuth server module', () => {
  const need = ['migrations/apply-portable', 'schema/manifest', 'oauth/authorization-server', 'oauth/client-registration', 'oauth/oauth-store', 'oauth/oauth-error', 'oauth/oidc-service', 'oauth/issuer-keys', 'oauth/consent-state', 'oauth/consent-flow', 'oauth/account-owned-d1-store'];
  for (const n of need) {
    const own = identity.exports['./' + n];
    const hosted = root.exports['./identity/' + n];
    assert.ok(own && hosted, `${n} must be exported from the identity package and the SDK root`);
    assert.ok(fs.existsSync(new URL('../' + own, import.meta.url)), `${n} target exists in the identity package`);
    assert.ok(fs.existsSync(new URL('../../../' + hosted, import.meta.url)), `${n} target exists from the SDK root`);
  }
  assert.ok(root.exports['./mcp/server/compose']);
});
