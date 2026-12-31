import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/frontend/plugins/plugin-customize-view.tsx', import.meta.url), 'utf8');
test('Cloudflare Settings uses per-plugin permission packs rather than a provider-wide authorization override', () => {
  assert.doesNotMatch(source, /Full Cloudflare authorization|Authorize full Cloudflare scope catalog|fullCloudflareAccess/);
  assert.match(source, /Permission pack/);
  assert.match(source, /Account authorization/);
  assert.match(source, /Pack requirements/);
});
test('unknown health does not force an already connected provider to reconnect', () => {
  assert.match(source, /setupStatus === "connected" && row.enabled &&\s*!\["auth_error", "unhealthy", "unreachable"\]\.includes\(row.healthStatus\)/);
});
