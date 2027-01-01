import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveModelForTurn } from '../../src/commands/shell.js';

function fixtureProject(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-account-model-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('CLI model execution prefers the account-owned provider credential over a machine key', async (t) => {
  const cwd = fixtureProject(t);
  let resolvedProvider = '';
  const result = await resolveModelForTurn(cwd, {
    hookEffectiveConfig: { model_key: 'meta:muse-spark-1.3' },
    env: { MODEL_API_KEY: 'machine-local-key' },
    resolveAccountProviderCredential: async (provider) => {
      resolvedProvider = provider;
      return {
        ok: true,
        credential: { provider, configured: true, source: 'account_vault', value: 'account-vault-key' },
      };
    },
    providerFetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://api.meta.ai/v1/models');
      assert.equal(init.headers.authorization, 'Bearer account-vault-key');
      return new Response(JSON.stringify({ data: [{ id: 'muse-spark-1.3' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    },
  });

  assert.equal(resolvedProvider, 'meta');
  assert.equal(result.credential.source, 'account_vault');
  assert.equal(result.model.provider_model_id, 'muse-spark-1.3');
});

test('CLI model execution uses the machine credential only when the account vault has no key', async (t) => {
  const cwd = fixtureProject(t);
  const result = await resolveModelForTurn(cwd, {
    hookEffectiveConfig: { model_key: 'meta:muse-spark-1.3' },
    env: { MODEL_API_KEY: 'machine-local-key' },
    resolveAccountProviderCredential: async () => ({ ok: false, error: 'provider_credential_not_found', status: 404 }),
    providerFetchImpl: async (_url, init) => {
      assert.equal(init.headers.authorization, 'Bearer machine-local-key');
      return new Response(JSON.stringify({ data: [{ id: 'muse-spark-1.3' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(result.credential.source, 'environment');
});

test('CLI model execution never bypasses an ambiguous account provider connection', async (t) => {
  const cwd = fixtureProject(t);
  await assert.rejects(() => resolveModelForTurn(cwd, {
    hookEffectiveConfig: { model_key: 'meta:muse-spark-1.3' },
    env: { MODEL_API_KEY: 'machine-local-key' },
    resolveAccountProviderCredential: async () => ({ ok: false, error: 'provider_connection_required', status: 409 }),
    providerFetchImpl: async () => { throw new Error('must_not_call_machine_provider'); },
  }), /provider_connection_required:meta/);
});

test('Cloudflare model discovery combines the machine token with account-owned Cloudflare identity', async (t) => {
  const cwd = fixtureProject(t);
  const accountId = '0123456789abcdef0123456789abcdef';
  const result = await resolveModelForTurn(cwd, {
    hookEffectiveConfig: { model_key: 'cloudflare:@cf/meta/llama-3.1-8b-instruct' },
    env: { CLOUDFLARE_API_TOKEN: 'machine-cloudflare-token' },
    resolveAccountProviderCredential: async () => ({
      ok: false,
      error: 'provider_credential_not_found',
      status: 404,
      account_id: accountId,
    }),
    providerFetchImpl: async (url, init) => {
      assert.equal(String(url), `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/models/search`);
      assert.equal(init.headers.authorization, 'Bearer machine-cloudflare-token');
      return new Response(JSON.stringify({
        success: true,
        result: [{ name: '@cf/meta/llama-3.1-8b-instruct', task: 'Text Generation' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(result.credential.account_id, accountId);
  assert.equal(result.model.provider_model_id, '@cf/meta/llama-3.1-8b-instruct');
});

test('CLI model execution does not hide account credential transport or authorization failures with machine keys', async (t) => {
  const cwd = fixtureProject(t);
  for (const error of ['identity_store_unavailable', 'credential_scope_not_granted', 'account_credential_unreachable']) {
    await assert.rejects(() => resolveModelForTurn(cwd, {
      hookEffectiveConfig: { model_key: 'meta:muse-spark-1.3' },
      env: { MODEL_API_KEY: 'machine-local-key' },
      resolveAccountProviderCredential: async () => ({ ok: false, error, status: 503 }),
      providerFetchImpl: async () => { throw new Error('must_not_fallback_to_machine_key'); },
    }), new RegExp(error + ':meta'));
  }
});

test('explicit local credential choice is honored, and hosted ACP rejects it', async (t) => {
  const cwd = fixtureProject(t);
  const options = {
    hookEffectiveConfig: { model_key: 'meta:muse-spark-1.3' },
    execCredentialSource: 'machine',
    env: { MODEL_API_KEY: 'machine-local-key' },
    resolveAccountProviderCredential: async () => { throw new Error('must_not_resolve_account_key'); },
    providerFetchImpl: async (_url, init) => {
      assert.equal(init.headers.authorization, 'Bearer machine-local-key');
      return new Response(JSON.stringify({ data: [{ id: 'muse-spark-1.3' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
  const result = await resolveModelForTurn(cwd, options);
  assert.equal(result.credential.source, 'environment');
  assert.equal(result.model.credential_plane, 'machine');
  await assert.rejects(resolveModelForTurn(cwd, { ...options, acpRunId: 'arun_test' }), /Hosted ACP cannot use machine-local provider credentials/);
});

test('explicit account-vault model resolves the pinned inventory key, not newest provider row', async (t) => {
  const cwd=fixtureProject(t);
  const model={model_key:'openai:gpt-6-luna',provider:'openai',provider_model_id:'gpt-6-luna',availability:'available',availability_source:'provider_api',credential_id:'usec_selected'};
  const options={
    execModelKey:model.model_key, execCredentialSource:'account_vault', env:{},
    modelInventory:{accountInventory:{ok:true,availableModels:[model]}},
    resolveAccountProviderCredential:async (provider,{credentialId})=>{
      assert.equal(provider,'openai'); assert.equal(credentialId,'usec_selected');
      return {ok:true,credential:{provider,credential_id:credentialId,configured:true,source:'account_vault',value:'test-key'}};
    },
    providerFetchImpl:async()=>new Response(JSON.stringify({data:[{id:'gpt-6-luna'}]}),{status:200,headers:{'content-type':'application/json'}}),
  };
  const result=await resolveModelForTurn(cwd,options);
  assert.equal(result.model.credential_id,'usec_selected');
  await assert.rejects(resolveModelForTurn(cwd,{...options,resolveAccountProviderCredential:async()=>({
    ok:true,credential:{credential_id:'different_key',configured:true,value:'test-key'}
  })}),/model_credential_binding_mismatch/);
});
test('account-vault routing fails closed on ambiguous model credential bindings', async (t) => {
  const cwd=fixtureProject(t);
  const model={model_key:'openai:gpt-6-luna',provider:'openai',provider_model_id:'gpt-6-luna',availability:'available',credential_id:'first'};
  await assert.rejects(resolveModelForTurn(cwd,{
    execModelKey:model.model_key,execCredentialSource:'account_vault',env:{},
    modelInventory:{accountInventory:{ok:true,availableModels:[model,{...model,credential_id:'second'}]}},
    resolveAccountProviderCredential:async()=>{throw new Error('must_not_resolve')},
  }),/provider_connection_required:openai/);
});
