import assert from 'node:assert/strict';
import test from 'node:test';
import { renderHostAdminAssets } from '../scripts/host-assets.mjs';

test('host-admin classic scripts and global styles are injected after Vite packaging', () => {
  const source = '<html><head><!-- AGENTSAM_HOST_ADMIN_STYLES --></head><body><!-- AGENTSAM_HOST_ADMIN_SCRIPTS --><script type="module" src="/assets/index.js"></script></body></html>';
  const result = renderHostAdminAssets(source);
  assert.match(result, /href="\/admin\/css\/admin\.css"/);
  assert.match(result, /href="\/admin\/css\/console\.css"/);
  assert.match(result, /<script src="\/admin\/js\/shell\.js"><\/script>/);
  assert.match(result, /<script src="\/admin\/js\/inspector\.js"><\/script>/);
  assert.doesNotMatch(result, /AGENTSAM_HOST_ADMIN_(?:STYLES|SCRIPTS)/);
});

test('host-admin asset injection refuses an incomplete SPA shell', () => {
  assert.throws(() => renderHostAdminAssets('<html><head></head><body></body></html>'), /missing host-admin asset placeholders/);
});
