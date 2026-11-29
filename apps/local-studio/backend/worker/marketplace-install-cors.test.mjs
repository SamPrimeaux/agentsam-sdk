import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_STORE_INSTALL_ORIGIN,
  isAllowedMarketplaceInstallOrigin,
  marketplaceInstallCorsHeaders,
} from './marketplace-install-cors.js';

test('only same-origin and the exact public App Store origin may start an authenticated install', () => {
  assert.equal(isAllowedMarketplaceInstallOrigin(null, 'https://agentsam.inneranimalmedia.com'), true);
  assert.equal(isAllowedMarketplaceInstallOrigin('https://agentsam.inneranimalmedia.com', 'https://agentsam.inneranimalmedia.com'), true);
  assert.equal(isAllowedMarketplaceInstallOrigin(APP_STORE_INSTALL_ORIGIN, 'https://agentsam.inneranimalmedia.com'), true);
  assert.equal(isAllowedMarketplaceInstallOrigin('https://evil.example', 'https://agentsam.inneranimalmedia.com'), false);
  assert.equal(isAllowedMarketplaceInstallOrigin('https://sub.apps.inneranimalmedia.com', 'https://agentsam.inneranimalmedia.com'), false);
});

test('marketplace CORS is exact-origin, credentialed and limited to install POSTs', () => {
  const headers = marketplaceInstallCorsHeaders(APP_STORE_INSTALL_ORIGIN);
  assert.equal(headers['access-control-allow-origin'], APP_STORE_INSTALL_ORIGIN);
  assert.equal(headers['access-control-allow-credentials'], 'true');
  assert.equal(headers['access-control-allow-methods'], 'POST, OPTIONS');
  assert.equal(headers['access-control-allow-headers'], 'accept, content-type');
  assert.equal(headers.vary, 'Origin');
  assert.deepEqual(marketplaceInstallCorsHeaders('https://evil.example'), {});
});
