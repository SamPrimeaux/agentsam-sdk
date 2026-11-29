import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCloudflareOAuthStateMetadata,
  resolveCloudflareAccountSelection,
} from '../src/routes.js';

const ACCOUNT_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ACCOUNT_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

test('Cloudflare PKCE state retains the selected account alongside requested permissions', () => {
  const metadata = buildCloudflareOAuthStateMetadata({
    scopes: ['account:read', 'workers-scripts:write'],
    selection: {
      capabilities: ['cloudflare.workers'],
      packs: ['developer-platform'],
      pluginKeys: ['cloudflare-developer-platform'],
    },
    selectedAccountId: ACCOUNT_A,
  });
  assert.equal(metadata.selected_account_id, ACCOUNT_A);
  assert.deepEqual(metadata.requested_scopes, ['account:read', 'workers-scripts:write']);
  assert.deepEqual(metadata.requested_capabilities, ['cloudflare.workers']);
  assert.deepEqual(metadata.requested_packs, ['developer-platform']);
  assert.deepEqual(metadata.requested_plugin_keys, ['cloudflare-developer-platform']);
});

test('callback uses the PKCE-selected account when token response omits account_id', () => {
  assert.deepEqual(resolveCloudflareAccountSelection({ selected_account_id: ACCOUNT_A }, {}), {
    ok: true,
    accountId: ACCOUNT_A,
    accountIdVerified: false,
  });
});

test('callback trusts matching provider account_id and rejects account drift', () => {
  assert.deepEqual(resolveCloudflareAccountSelection({ selected_account_id: ACCOUNT_A }, { account_id: ACCOUNT_A }), {
    ok: true,
    accountId: ACCOUNT_A,
    accountIdVerified: true,
  });
  assert.deepEqual(resolveCloudflareAccountSelection({ selected_account_id: ACCOUNT_A }, { account_id: ACCOUNT_B }), {
    ok: false,
    error: 'cloudflare_account_mismatch',
  });
});

test('callback rejects malformed account identifiers in state or token response', () => {
  assert.equal(resolveCloudflareAccountSelection({ selected_account_id: 'Cloudflare' }, {}).error, 'cloudflare_invalid_account_id');
  assert.equal(resolveCloudflareAccountSelection({}, { account_id: 'Cloudflare' }).error, 'cloudflare_invalid_account_id');
});
