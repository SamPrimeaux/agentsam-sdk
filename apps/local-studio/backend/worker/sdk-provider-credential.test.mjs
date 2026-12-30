import assert from 'node:assert/strict';
import test from 'node:test';
import { handleSdkProviderCredentialRequest } from './sdk-provider-credential.js';
import { encryptVaultSecret, importVaultMasterKey, mintVaultMasterKeyV1 } from '@inneranimalmedia/agentsam-vault';

function request(body, method = 'POST', token = 'aak_test') {
  return new Request('https://agentsam.inneranimalmedia.com/api/sdk/provider-credentials/resolve', {
    method,
    headers: { 'content-type': 'application/json', authorization: 'Bearer '+token },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
}
function makeEnv(rows = []) {
  const calls = [];
  return {
    calls,
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async all() {
                calls.push({ sql, args });
                if (sql.includes("kind = 'provider_key'")) {
                  return { results: rows.filter((row) => !row.kind || row.kind === 'provider_key') };
                }
                if (sql.includes("kind IN ('provider_key', 'credential_bundle')")) {
                  return { results: rows.filter((row) => row.kind === 'provider_key' || row.kind === 'credential_bundle') };
                }
                return { results: rows };
              },
            };
          },
        };
      },
    },
  };
}

test('account CLI receives only its selected Meta provider key with no-store headers', async () => {
  const env = makeEnv([{ id: 'usec_meta', service_name: 'meta', secret_type: 'api_key', metadata_json: '{}' }]);
  let resolution;
  const response = await handleSdkProviderCredentialRequest(request({ provider: 'meta', credential_id: 'usec_meta' }), env, {
    resolveAccount: async () => 'au_account_a',
    resolveCredential: async (_env, accountId, input) => {
      resolution = { accountId, input };
      return { value: 'meta-secret-value', credentialId: 'usec_meta' };
    },
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.provider, 'meta');
  assert.equal(body.credential_id, 'usec_meta');
  assert.equal(body.source, 'account_vault');
  assert.equal(body.value, 'meta-secret-value');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(resolution.accountId, 'au_account_a');
  assert.equal(resolution.input.provider, 'meta');
  assert.equal(resolution.input.credentialId, 'usec_meta');
  assert.equal(resolution.input.actor, 'agentsam:cli:model-runtime');
});

test('native Local Studio session resolves the same canonical account for provider credentials', async () => {
  const env = makeEnv([{ id: 'usec_meta', service_name: 'meta', secret_type: 'api_key', metadata_json: '{}' }]);
  let resolvedAccount = '';
  let apiKeyFallbackCalled = false;
  const response = await handleSdkProviderCredentialRequest(request({ provider: 'meta', credential_id: 'usec_meta' },'POST','native_session_fixture'), env, {
    resolveSessionUser: async () => ({ id: 'user_native_session' }),
    resolveAccountIdForUser: async (_db, userId) => {
      assert.equal(userId, 'user_native_session');
      return 'au_account_a';
    },
    resolveAccount: async () => { apiKeyFallbackCalled = true; return null; },
    resolveCredential: async (_env, accountId) => {
      resolvedAccount = accountId;
      return { value: 'meta-secret-value', credentialId: 'usec_meta' };
    },
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(resolvedAccount, 'au_account_a');
  assert.equal(apiKeyFallbackCalled, false);
});

test('native session identity-store failures fail closed without downgrading to API-key auth', async () => {
  const env = makeEnv([{ id: 'usec_meta', service_name: 'meta', secret_type: 'api_key', metadata_json: '{}' }]);
  let apiKeyFallbackCalled = false;
  const response = await handleSdkProviderCredentialRequest(request({ provider: 'meta' },'POST','native_session_fixture'), env, {
    resolveSessionUser: async () => { throw new Error('identity_store_unavailable'); },
    resolveAccountIdForUser: async () => 'au_account_a',
    resolveAccount: async () => { apiKeyFallbackCalled = true; return 'au_account_a'; },
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'identity_store_unavailable');
  assert.equal(apiKeyFallbackCalled, false);
});

test('provider credential endpoint rejects unauthenticated callers before reading the vault', async () => {
  const env = makeEnv([{ id: 'usec_meta', service_name: 'meta', secret_type: 'api_key', metadata_json: '{}' }]);
  let resolved = false;
  const response = await handleSdkProviderCredentialRequest(request({ provider: 'meta' }), env, {
    resolveAccount: async () => null,
    resolveCredential: async () => { resolved = true; return { value: 'secret' }; },
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthorized_account_cli');
  assert.equal(resolved, false);
  assert.equal(env.calls.length, 0);
});

test('provider credential endpoint requires an explicit choice when aliases are connected separately', async () => {
  const env = makeEnv([
    { id: 'usec_meta', service_name: 'meta', secret_type: 'api_key', metadata_json: '{}' },
    { id: 'usec_muse', service_name: 'muse', secret_type: 'api_key', metadata_json: '{}' },
  ]);
  const response = await handleSdkProviderCredentialRequest(request({ provider: 'meta' }), env, {
    resolveAccount: async () => 'au_account_a',
    resolveCredential: async () => { throw new Error('must_not_resolve_ambiguous_credentials'); },
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'provider_connection_required');
});

test('provider credential endpoint does not substitute the owner account ID for Cloudflare account identity', async () => {
  const env = makeEnv([{ id: 'usec_cf', service_name: 'cloudflare', secret_type: 'api_key', metadata_json: '{}' }]);
  let resolved = false;
  const response = await handleSdkProviderCredentialRequest(request({ provider: 'cloudflare' }), env, {
    resolveAccount: async () => 'au_account_a',
    resolveCredential: async () => { resolved = true; return { value: 'cf-token', credentialId: 'usec_cf' }; },
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'cloudflare_account_id_required');
  assert.equal(resolved, false);
});

test('Cloudflare account identity can come from an active account credential bundle without exposing its secret', async () => {
  const env = makeEnv([{
    id: 'sec_cloudflare_r2',
    service_name: 'cloudflare',
    secret_type: 'credential',
    kind: 'credential_bundle',
    is_active: 1,
    metadata_json: JSON.stringify({ cloudflare_account_id: '0123456789abcdef0123456789abcdef' }),
  }]);
  let credentialResolved = false;
  const response = await handleSdkProviderCredentialRequest(request({ provider: 'cloudflare' }), env, {
    resolveAccount: async () => 'au_account_a',
    resolveCredential: async () => { credentialResolved = true; return { value: 'must_not_use_bundle_as_api_token' }; },
  });
  const body = await response.json();
  assert.equal(response.status, 404);
  assert.equal(body.error, 'provider_credential_not_found');
  assert.equal(body.cloudflare_account_id, '0123456789abcdef0123456789abcdef');
  assert.equal(credentialResolved, false);
});

test('Cloudflare account identity ignores inactive credential bundles', async () => {
  const env = makeEnv([{
    id: 'sec_cloudflare_old',
    service_name: 'cloudflare',
    secret_type: 'credential',
    kind: 'credential_bundle',
    is_active: 0,
    metadata_json: JSON.stringify({ cloudflare_account_id: '0123456789abcdef0123456789abcdef' }),
  }]);
  const response = await handleSdkProviderCredentialRequest(request({ provider: 'cloudflare' }), env, {
    resolveAccount: async () => 'au_account_a',
  });
  const body = await response.json();
  assert.equal(response.status, 404);
  assert.equal(body.error, 'provider_credential_not_found');
  assert.equal(body.cloudflare_account_id, undefined);
});

test('provider credential endpoint rejects unsupported providers and non-POST requests', async () => {
  const env = makeEnv([]);
  const unsupported = await handleSdkProviderCredentialRequest(request({ provider: 'ollama' }), env, {
    resolveAccount: async () => 'au_account_a',
  });
  assert.equal(unsupported.status, 400);
  assert.equal((await unsupported.json()).error, 'unsupported_provider');
  const method = await handleSdkProviderCredentialRequest(request({}, 'GET'), env);
  assert.equal(method.status, 405);
});

test('account CLI endpoint decrypts the real account Vault row and records credential use', async () => {
  const accountId = 'au_account_a';
  const masterKey = mintVaultMasterKeyV1();
  const secret = 'meta_account_vault_integration_secret';
  const secretName = 'meta_model_api';
  const aad = accountId + ':meta:' + secretName;
  const encrypted = await encryptVaultSecret(await importVaultMasterKey(masterKey), secret, aad);
  const rows = [{
    id: 'usec_meta_live',
    account_id: accountId,
    secret_name: secretName,
    service_name: 'meta',
    secret_type: 'api_key',
    kind: 'provider_key',
    is_active: 1,
    expires_at: null,
    scopes_json: '[]',
    metadata_json: JSON.stringify({ key_version: 1, aad_bound: true, last4: 'cret' }),
    secret_value_encrypted: encrypted,
  }];
  const updates = [];
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (sql.includes('SELECT id, service_name, metadata_json, secret_type')) {
                const [owner, ...services] = args;
                return { results: rows.filter(row => row.account_id === owner && services.includes(row.service_name)) };
              }
              if (sql.includes('SELECT id, account_id, secret_name, service_name, secret_value_encrypted')) {
                const [owner, service, kind, selectedId] = args;
                return { results: rows.filter(row => row.account_id === owner
                  && row.service_name === service && row.kind === kind
                  && row.is_active === 1 && (!selectedId || row.id === selectedId)) };
              }
              return { results: [] };
            },
            async run() {
              updates.push({ sql, args });
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  const response = await handleSdkProviderCredentialRequest(request({ provider: 'meta' }), {
    DB, VAULT_MASTER_KEY: masterKey,
  }, { resolveAccount: async () => accountId });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.value, secret);
  assert.equal(body.credential_id, 'usec_meta_live');
  assert.ok(updates.some(update => update.sql.includes('usage_count')));
  assert.ok(updates.some(update => update.sql.includes('secret_audit_log')));
});

test('several active keys for one provider resolve to the latest unless a credential is chosen', async () => {
  const env = makeEnv([
    { id: 'usec_new', service_name: 'openai', secret_type: 'api_key', metadata_json: '{}' },
    { id: 'usec_old', service_name: 'openai', secret_type: 'api_key', metadata_json: '{}' },
  ]);
  const seen = [];
  const resolveCredential = async (_env, _accountId, input) => { seen.push(input); return { value: 'openai-secret', credentialId: input.credentialId || 'usec_new' }; };
  const latest = await handleSdkProviderCredentialRequest(request({ provider: 'openai' }), env, { resolveAccount: async () => 'au_account_a', resolveCredential });
  const body = await latest.json();
  assert.equal(latest.status, 200);
  assert.equal(body.credential_id, 'usec_new');
  assert.equal(body.selection, 'latest_of_connections');
  assert.equal(body.connection_count, 2);
  assert.equal(seen[0].allowLatest, true);
  const chosen = await handleSdkProviderCredentialRequest(request({ provider: 'openai', credential_id: 'usec_old' }), env, { resolveAccount: async () => 'au_account_a', resolveCredential });
  const picked = await chosen.json();
  assert.equal(picked.credential_id, 'usec_old');
  assert.equal(Object.hasOwn(picked, 'selection'), false);
  assert.equal(seen[1].allowLatest, false);
});

test('browser requests cannot export provider material even with a valid session or key',async()=>{
  for (const header of ['cookie','origin','sec-fetch-site']) {
    const req=request({provider:'meta'});
    req.headers.set(header,'fixture');
    let called=false;
    const result=await handleSdkProviderCredentialRequest(req,makeEnv(),{resolveAccount:async()=>{called=true;return 'a'},resolveSessionUser:async()=>{called=true;return {id:'a'}}});
    assert.equal(result.status,403);assert.equal(called,false);
  }
});
test('API key requests never borrow browser session authority',async()=>{
  let sessionCalled=false;
  const result=await handleSdkProviderCredentialRequest(request({provider:'meta'}),makeEnv(),{
    resolveAccount:async()=>null,
    resolveSessionUser:async()=>{sessionCalled=true;return {id:'admin'}}
  });
  assert.equal(result.status,401);assert.equal(sessionCalled,false);
});
