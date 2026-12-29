import test from 'node:test';
import assert from 'node:assert/strict';
import { renderModelsStatus } from '../../src/commands/models.js';
import { getAccountModelInventory, getAccountProviderCredential } from '../../src/commands/account-model-inventory.js';

test('account model inventory uses the AgentSam Worker and scoped bearer authority', async () => {
  let request;
  const result = await getAccountModelInventory({
    authority: { value: 'test-account-bearer', source: 'agentsam_api_key' },
    root: process.cwd(),
    fetchImpl: async (url, init) => {
      request = { url: String(url), init };
      return new Response(JSON.stringify({
        ok: true,
        account_id: 'acct_test',
        providers: [{ id: 'meta', label: 'Meta Model API', configured: true }],
        availableModels: [{ model_key: 'meta:muse-test', provider: 'meta', label: 'Muse Test' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.available, true);
  assert.match(request.url, /agentsam\.inneranimalmedia\.com\/api\/llm\/inventory/);
  assert.equal(request.init.method, 'GET');
  assert.equal(request.init.headers.Authorization, 'Bearer test-account-bearer');
  assert.equal(result.inventory.account_id, 'acct_test');
  assert.equal(JSON.stringify(result).includes('test-account-bearer'), false);
});

test('account model inventory does not make a request without account authority', async () => {
  let called = false;
  const result = await getAccountModelInventory({
    authority: { value: '', error: 'account_authority_unavailable' },
    fetchImpl: async () => { called = true; throw new Error('must_not_fetch'); },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'account_authority_unavailable');
  assert.equal(called, false);
});

test('model status distinguishes account-vault models from machine-local credentials', () => {
  const status = {
    providers: [],
    discovery: {},
    providerModels: {},
    catalogModels: [],
    availableModels: [],
    local: { online: false, models: [], error: null },
    accountInventory: {
      ok: true,
      credential_plane: 'account_vault',
      providers: [{ id: 'meta', label: 'Meta Model API (Muse)', configured: true }],
      providerModels: {
        meta: [{ model_key: 'meta:muse-test', provider: 'meta', provider_model_id: 'muse-test', label: 'Muse Test Model' }],
      },
      availableModels: [
        { model_key: 'meta:muse-test', provider: 'meta', provider_model_id: 'muse-test', label: 'Muse Test Model' },
      ],
    },
  };
  const output = renderModelsStatus(status);
  assert.match(output, /Account vault/);
  assert.match(output, /Muse Test Model/);
  assert.match(output, /separate from machine-local credentials/);
});


test('account provider credential is resolved through the authenticated Worker without local persistence', async () => {
  let request;
  const result = await getAccountProviderCredential('meta', {
    authority: { value: 'test-account-bearer', source: 'agentsam_api_key' },
    fetchImpl: async (url, init) => {
      request = { url: String(url), init };
      return new Response(JSON.stringify({
        ok: true, provider: 'meta', source: 'account_vault',
        credential_id: 'usec_meta', value: 'account-vault-meta-secret',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.credential.source, 'account_vault');
  assert.equal(result.credential.credential_id, 'usec_meta');
  assert.equal(result.credential.value, 'account-vault-meta-secret');
  assert.ok(request.url.includes('/api/sdk/provider-credentials/resolve'));
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.headers.Authorization, 'Bearer test-account-bearer');
  assert.deepEqual(JSON.parse(request.init.body), { provider: 'meta' });
  assert.equal(JSON.stringify(request).includes('account-vault-meta-secret'), false);
});

test('Cloudflare account identity metadata is retained when the model API key remains machine-local', async () => {
  const result = await getAccountProviderCredential('cloudflare', {
    authority: { value: 'test-account-bearer', source: 'agentsam_local_studio_session' },
    fetchImpl: async () => new Response(JSON.stringify({
      ok: false,
      error: 'provider_credential_not_found',
      cloudflare_account_id: '0123456789abcdef0123456789abcdef',
    }), { status: 404, headers: { 'content-type': 'application/json' } }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'provider_credential_not_found');
  assert.equal(result.account_id, '0123456789abcdef0123456789abcdef');
});

test('account provider credential does not call the Worker without account authority', async () => {
  let called = false;
  const result = await getAccountProviderCredential('meta', {
    authority: { value: '', error: 'account_authority_unavailable' },
    fetchImpl: async () => { called = true; throw new Error('must_not_fetch'); },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'account_authority_unavailable');
  assert.equal(called, false);
});

test('account provider credential preserves explicit connection-selection failures', async () => {
  const result = await getAccountProviderCredential('meta', {
    authority: { value: 'test-account-bearer', source: 'agentsam_api_key' },
    fetchImpl: async () => new Response(JSON.stringify({ ok: false, error: 'provider_connection_required' }), {
      status: 409, headers: { 'content-type': 'application/json' },
    }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'provider_connection_required');
  assert.equal(result.status, 409);
});

test('model inventory and provider credentials do not cross installation boundaries', async () => {
  const authority = { value: 'fixture', session: { host_origin: 'https://self-host.example.test' } };
  const fetchImpl = async () => assert.fail('must not transmit session to the wrong host');
  for (const call of [getAccountModelInventory, options => getAccountProviderCredential('openai', options)]) {
    const mismatch = await call({ authority, hostOrigin:'https://other.example.test', fetchImpl });
    assert.equal(mismatch.error, 'account_session_host_mismatch');
    assert.equal(mismatch.status, 403);
    const configuredMismatch = await call({ authority, env:{AGENTSAM_HOST_ORIGIN:'https://other.example.test'}, fetchImpl });
    assert.equal(configuredMismatch.error, 'account_session_host_mismatch');
    const missing = await call({ authority, hostId:'not-a-host', fetchImpl });
    assert.equal(missing.error, 'app_host_not_found');
    assert.equal(missing.status, 400);
  }
});

test('account model inventory resolves to the signed-in installation and refuses redirects', async () => {
  let request;
  const result = await getAccountModelInventory({
    authority:{ value:'fixture', session:{host_origin:'https://self-host.example.test'} },
    fetchImpl:async(url,init)=>{request={url,init};return Response.json({ok:true,availableModels:[]});},
  });
  assert.equal(result.ok,true);
  assert.equal(request.url,'https://self-host.example.test/api/llm/inventory');
  assert.equal(request.init.redirect,'error');
});
