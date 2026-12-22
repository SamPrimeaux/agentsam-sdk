import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudflarePluginOAuthStore } from './cloudflare-plugin-oauth.js';
import { resolveCloudflareCodeModeConnection } from './cloudflare-code-mode.js';
import { createPluginOAuthTestFixture } from './plugin-oauth-test-fixture.mjs';
import { ensurePluginOAuthInstallation, savePluginOAuthGrant } from './plugin-oauth-store.js';

const OWNER='au_customer';
const A='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const C='cccccccccccccccccccccccccccccccc';
const SCOPES=['offline_access','workers-scripts.read','analytics.read'];

async function fixture(t) {
  const f=createPluginOAuthTestFixture({ providers:[{
    id:'plg_cloudflare',pluginKey:'cloudflare',provider:'cloudflare',
    connectUrl:'/api/connections/cloudflare/start',defaults:['offline_access'],
    available:SCOPES,required:[],
  }] });
  t.after(()=>f.sqlite.close());
  async function add(owner, providerAccountId, token) {
    const {plugin,installation}=await ensurePluginOAuthInstallation(f.env,{
      accountId:owner,pluginKey:'cloudflare',providerKey:'cloudflare',
      instanceKey:providerAccountId,providerAccountId,
    });
    const expiresAt=Math.floor(Date.now()/1000)+3600;
    await savePluginOAuthGrant(f.env,{
      accountId:owner,pluginId:plugin.id,installationId:installation.id,
      grantKind:'provider',providerKey:'cloudflare',providerAccountId,
      clientId:f.env.CLOUDFLARE_OAUTH_CLIENT_ID,
      credentials:{access_token:token,refresh_token:'test-refresh',expires_at:expiresAt},
      scopes:SCOPES,expiresAt,
    });
    return installation;
  }
  return {...f,add};
}

test('Code Mode resolves selected account through canonical grant on raw Worker env',async t=>{
  const f=await fixture(t);
  await f.add(OWNER,A,'test-a');
  await f.add(OWNER,B,'test-b');
  await f.add('au_other_customer',C,'test-c');
  f.env.CLOUDFLARE_API_TOKEN='platform-token-must-not-be-used';
  assert.equal(f.env.pluginOAuthStore,undefined);
  const neverFetch=()=>assert.fail('fresh grants require no network refresh');
  await assert.rejects(resolveCloudflareCodeModeConnection(f.env,OWNER,{fetchImpl:neverFetch}),
    {code:'cloudflare_account_selection_required'});
  const selected=await resolveCloudflareCodeModeConnection(f.env,OWNER,{accountId:B,fetchImpl:neverFetch});
  assert.deepEqual(selected,{accountId:B,accessToken:'test-b'});
  const canonical=await createCloudflarePluginOAuthStore(f.env).resolveAccessToken(OWNER,{connectionId:B});
  assert.deepEqual(canonical.grantedScopes,SCOPES);
  assert.ok(!f.log.some(entry=>entry.sql.includes('user_oauth_tokens')));
  await assert.rejects(resolveCloudflareCodeModeConnection(f.env,OWNER,{accountId:C}),
    {code:'cloudflare_account_not_found'});
  await assert.rejects(resolveCloudflareCodeModeConnection(f.env,'au_no_grant',{}),
    {code:'cloudflare_connection_missing'});
});

test('explicit malformed account selector never falls back to another grant',async t=>{
  const f=await fixture(t);
  await f.add(OWNER,A,'test-a');
  const store=createCloudflarePluginOAuthStore(f.env);
  await assert.rejects(store.resolveAccessToken(OWNER,{connectionId:'not-an-account'}),
    {code:'cloudflare_account_identifier_required'});
  assert.equal(await store.loadConnection(OWNER,{connectionId:'not-an-account'}),null);
});

test('disabled installation cannot execute even with unexpired token',async t=>{
  const f=await fixture(t);
  const installation=await f.add(OWNER,A,'test-a');
  const store=createCloudflarePluginOAuthStore(f.env);
  f.sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0,setup_status='disabled' WHERE id=?")
    .run(installation.id);
  await assert.rejects(store.resolveAccessToken(OWNER,{connectionId:A}),
    {code:'cloudflare_connection_disabled'});
  await assert.rejects(resolveCloudflareCodeModeConnection(f.env,OWNER,{accountId:A}),
    {code:'cloudflare_connection_disabled'});
});
