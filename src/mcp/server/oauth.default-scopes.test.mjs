import test from 'node:test';
import assert from 'node:assert/strict';
import { protectedResourceMetadata } from './oauth.js';
import { buildRcManifest } from './rc/manifest.js';

test('RC protected-resource metadata advertises read-only default scopes the plugin can consume', () => {
  const manifest = buildRcManifest({ issuer: 'https://issuer.example', resource: 'https://issuer.example/mcp' });
  const meta = protectedResourceMetadata(manifest, {});
  assert.ok(meta.default_scopes.length > 0);
  assert.ok(meta.default_scopes.every((scope) => meta.scopes_supported.includes(scope)));
  const mutating = manifest.tools.filter((t) => t.annotations?.readOnlyHint !== true).flatMap((t) => t.required_scopes);
  for (const scope of mutating) assert.ok(!meta.default_scopes.includes(scope));
});
