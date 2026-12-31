import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertConnectionOwner,
  cloudflareConnectionSafeStatus,
  resolveCloudflareOAuthClient,
} from '../src/index.js';
import {
  buildCloudflareOAuthStateMetadata,
  handleCloudflareConnectionRequest,
  unionCloudflareScopes,
} from '../src/routes.js';
import { refreshCloudflareUserOauthToken, resolveCloudflareCredential } from '../src/credential.js';

const permissionRegistry = {
  async getOAuthPermissionCatalog(providerKey) {
    assert.equal(providerKey, 'cloudflare');
    return {
      baselineScopes: ['offline_access', 'account-settings.read'],
      defaultPacks: ['watch'],
      allowFullCatalogOptIn: true,
      availablePermissions: [{ scope: 'catalog.extra.read', label: 'Extra', category: 'extra' }],
      aliases: { media: ['store', 'create'] },
      packs: [
        { id: 'watch', label: 'Watch', scopes: ['workers-observability.read'] },
        { id: 'store', label: 'Store', scopes: ['d1.read', 'd1.write'] },
        { id: 'create', label: 'Create', scopes: ['images.read', 'images.write'] },
      ],
      capabilities: [{ id: 'cloudflare.r2', scopes: ['workers-r2.read', 'workers-r2.write'] }],
    };
  },
  async getActiveGrantedScopes() {
    return [];
  },
};

describe('cloudflare connector', () => {
  it('reports not_configured when credentials are absent', () => {
    const client = resolveCloudflareOAuthClient({});
    assert.equal(client.status, 'not_configured');
    assert.equal(client.configured, false);
    assert.equal(client.productionReady, false);
  });

  it('loads fake fixtures without treating them as production authority', () => {
    const client = resolveCloudflareOAuthClient({
      CLOUDFLARE_OAUTH_CLIENT_ID: 'sillynotreal',
    });
    assert.equal(client.configured, true);
    assert.equal(client.fixture, true);
    assert.equal(client.productionReady, false);
    assert.equal(client.status, 'fixture');
  });

  it('never includes secrets in safe status output', () => {
    const status = cloudflareConnectionSafeStatus({
      CLOUDFLARE_OAUTH_CLIENT_ID: 'sillynotreal',
      CLOUDFLARE_OAUTH_CLIENT_SECRET: 'sillynotreal-secret',
    });
    const blob = JSON.stringify(status);
    assert.equal(blob.includes('sillynotreal-secret'), false);
    assert.equal(status.token_auth_method, 'none_pkce');
    assert.equal(status.configured, false);
  });

  it('denies cross-account connection access', () => {
    const record = { ownerId: 'sam', connectionId: 'c1' };
    assert.throws(() => assertConnectionOwner(record, 'connor'), /cloudflare_connection_forbidden/);
    assert.equal(assertConnectionOwner(record, 'sam').connectionId, 'c1');
  });

  it('supports a production PKCE client with no client secret', () => {
    const client = resolveCloudflareOAuthClient({
      CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
    });
    assert.equal(client.productionReady, true);
    assert.equal(client.clientIdConfigured, true);
    assert.equal(client.tokenAuthMethod, 'none_pkce');
  });

  it('keeps connector return paths same-origin', async () => {
    const oauthState = new Map();
    const response = await handleCloudflareConnectionRequest(
      new Request('https://agentsam.example/api/connections/cloudflare/start?return_to=https://untrusted.example/after', {
        headers: {
          authorization: 'Bearer fixture',
          accept: 'application/json',
        },
      }),
      {
        oauthState,
        fixtureSessions: new Map([['fixture', 'user_123']]),
        CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
      },
      { permissionRegistry },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(oauthState.size, 1);
    const stored = [...oauthState.values()][0];
    assert.equal(stored.returnTo, '');
  });


  it('uses the hosted registered client even when a stale identity client is present, without a new consent', async () => {
    const id='a'.repeat(32), granted=['offline_access','account-settings.read','workers-observability.read'];
    const clientId='registered-infrastructure-client';
    const scopeRegistry={...permissionRegistry,getActiveGrantedScopes:async(input)=>{
      assert.equal(input.oauthClientId,clientId); return granted;
    }};
    let saved=0;
    const store={
      resolveOAuthClient:async()=>({clientId,redirectUri:'https://agentsam.example/api/connections/cloudflare/callback'}),
      loadConnection:async(owner)=>({ownerId:owner,connectionId:id,status:'connected',scopes:granted}),
      resolveAccessToken:async()=>({bearerToken:'secret',accountId:id,grantedScopes:granted}),
      saveState:async input=>{saved++;assert.equal(input.clientId,clientId);assert.equal(input.redirectUri,'https://agentsam.example/api/connections/cloudflare/callback');},
    };
    const env={DB:{},pluginOAuthStore:store,fixtureSessions:new Map([['fixture','user_123']]),CLOUDFLARE_OAUTH_CLIENT_ID:'stale-identity-client'};
    const start='https://agentsam.example/api/connections/cloudflare/start?format=json';
    const request=url=>new Request(url,{headers:{authorization:'Bearer fixture',accept:'application/json'}});
    const already=await handleCloudflareConnectionRequest(request(start),env,{permissionRegistry:scopeRegistry});
    assert.equal((await already.json()).already_authorized,true);
    assert.equal(saved,0);
    store.resolveAccessToken=async()=>({bearerToken:'secret',accountId:id,grantedScopes:['account-settings.read']});
    const narrowed=await handleCloudflareConnectionRequest(request(start),env,{permissionRegistry:scopeRegistry});
    assert.equal(narrowed.status,409);
    assert.equal((await narrowed.json()).error,'cloudflare_grant_scope_changed');
    assert.equal(saved,0);
    const upgrade=await handleCloudflareConnectionRequest(request(start+'&packs=store'),env,{permissionRegistry:scopeRegistry});
    assert.equal(new URL((await upgrade.json()).authorize_url).searchParams.get('client_id'),clientId);
    assert.equal(saved,1);
    store.resolveOAuthClient=async()=>null;
    const unavailable=await handleCloudflareConnectionRequest(request(start),env,{permissionRegistry:scopeRegistry});
    assert.equal(unavailable.status,503);
    assert.equal(saved,1);
  });

  it('reuses the valid selected grant without PKCE state or a second consent', async () => {
    const id='a'.repeat(32), granted=['offline_access','account-settings.read','workers-observability.read'];
    let saved=0,resolved=0,reconciled=0;
    const store={
      loadConnection:async(owner,options)=>({ownerId:owner,connectionId:id,status:'connected',scopes:granted,account_selection_required:false}),
      resolveAccessToken:async(owner,options)=>{assert.equal(owner,'user_123');assert.equal(options.connectionId,id);resolved++;return {bearerToken:'fixture-secret',accountId:id};},
      reconcileExistingGrant:async(owner)=>{assert.equal(owner,'user_123');reconciled++;},
      saveState:async()=>{saved++;},
    };
    const env={DB:{},pluginOAuthStore:store,fixtureSessions:new Map([['fixture','user_123']]),CLOUDFLARE_OAUTH_CLIENT_ID:'real-client-id'};
    const registry={...permissionRegistry,getActiveGrantedScopes:async()=>granted};
    const base='https://agentsam.example/api/connections/cloudflare/start?return_to=/settings/integrations';
    const request=(url,json=true)=>new Request(url,{headers:{authorization:'Bearer fixture',...(json?{accept:'application/json'}:{})}});
    const response=await handleCloudflareConnectionRequest(request(base),env,{permissionRegistry:registry});
    const payload=await response.json();
    assert.equal(payload.already_authorized,true);
    assert.equal(payload.connection_id,id);
    assert.equal(new URL(payload.authorize_url).origin,'https://agentsam.example');
    assert.equal(JSON.stringify(payload).includes('fixture-secret'),false);
    assert.equal(saved,0);assert.equal(resolved,1);assert.equal(reconciled,1);
    const desktopReturn='agentsamstudio://connection/callback?provider=cloudflare';
    const desktopUrl=new URL(base);desktopUrl.searchParams.set('return_to',desktopReturn);
    const desktop=await handleCloudflareConnectionRequest(request(desktopUrl.toString()),env,{permissionRegistry:registry});
    const desktopPayload=await desktop.json();
    assert.equal(desktopPayload.already_authorized,true);
    assert.equal(new URL(desktopPayload.return_url).protocol,'agentsamstudio:');
    assert.equal(new URL(desktopPayload.authorize_url).origin,'https://agentsam.example');
    const browser=await handleCloudflareConnectionRequest(request(base,false),env,{permissionRegistry:registry});
    assert.equal(browser.status,302);assert.equal(new URL(browser.headers.get('location')).origin,'https://agentsam.example');
    const upgrade=await handleCloudflareConnectionRequest(request(base+'&packs=store'),env,{permissionRegistry:registry});
    assert.equal(new URL((await upgrade.json()).authorize_url).origin,'https://dash.cloudflare.com');
    assert.equal(saved,1);
    const forced=await handleCloudflareConnectionRequest(request(base+'&force_reauth=1'),env,{permissionRegistry:registry});
    assert.equal(new URL((await forced.json()).authorize_url).origin,'https://dash.cloudflare.com');
    assert.equal(saved,2);
    store.resolveAccessToken=async()=>{throw Object.assign(new Error('transient'),{code:'cloudflare_token_refresh_failed'});};
    const unavailable=await handleCloudflareConnectionRequest(request(base),env,{permissionRegistry:registry});
    assert.equal(unavailable.status,503);assert.equal(saved,2);
    store.resolveAccessToken=async()=>null;
    const custody=await handleCloudflareConnectionRequest(request(base),env,{permissionRegistry:registry});
    assert.equal(custody.status,503);assert.equal(saved,2);
    store.loadConnection=async()=>({connectionId:id,status:'connected',account_selection_required:true});
    const ambiguous=await handleCloudflareConnectionRequest(request(base),env,{permissionRegistry:registry});
    assert.equal(ambiguous.status,409);assert.equal(saved,2);
    store.loadConnection=async()=>({connectionId:id,status:'connected',account_selection_required:false});
    store.resolveAccessToken=async()=>{throw Object.assign(new Error('revoked'),{code:'cloudflare_reconnect_required'});};
    const reconnect=await handleCloudflareConnectionRequest(request(base),env,{permissionRegistry:registry});
    assert.equal(new URL((await reconnect.json()).authorize_url).origin,'https://dash.cloudflare.com');
    assert.equal(saved,3);
  });

  it('redirects browser starts to Cloudflare authorization', async () => {
    const oauthState = new Map();
    const response = await handleCloudflareConnectionRequest(
      new Request('https://agentsam.example/api/connections/cloudflare/start', {
        headers: { authorization: 'Bearer fixture' },
      }),
      {
        fixtureSessions: new Map([['fixture', 'user_123']]),
        oauthState,
        CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
      },
      { permissionRegistry },
    );

    assert.equal(response.status, 302);
    const location = new URL(response.headers.get('location'));
    assert.equal(location.origin, 'https://dash.cloudflare.com');
    assert.equal(location.pathname, '/oauth2/auth');
    assert.equal(location.searchParams.get('client_id'), 'real-client-id');
    assert.equal(location.searchParams.get('redirect_uri'), 'https://agentsam.example/api/connections/cloudflare/callback');
    assert.equal(oauthState.size, 1);
  });


  it('lists host-owned permission packs without treating offerable scopes as granted', async () => {
    const response = await handleCloudflareConnectionRequest(
      new Request('https://agentsam.example/api/connections/cloudflare/permissions', {
        headers: { authorization: 'Bearer fixture', accept: 'application/json' },
      }),
      {
        fixtureSessions: new Map([['fixture', 'user_123']]),
        oauthState: new Map(),
      },
      { permissionRegistry },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.ok(body.available_permissions.some((permission) => permission.scope === 'd1.write'));
    assert.ok(body.registered_packs.some((pack) => pack.pack_id === 'store'));
    assert.deepEqual(body.granted_scopes, []);
  });

  it('uses host-provided default packs and rejects unregistered pack IDs', async () => {
    const oauthState = new Map();
    const response = await handleCloudflareConnectionRequest(
      new Request('https://agentsam.example/api/connections/cloudflare/start', {
        headers: { authorization: 'Bearer fixture', accept: 'application/json' },
      }),
      {
        fixtureSessions: new Map([['fixture', 'user_123']]),
        oauthState,
        CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
      },
      { permissionRegistry },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.scopes.includes('workers-observability.read'));
    assert.ok(body.scopes.includes('account-settings.read'));

    const rejected = await handleCloudflareConnectionRequest(
      new Request('https://agentsam.example/api/connections/cloudflare/start?packs=not-registered', {
        headers: { authorization: 'Bearer fixture', accept: 'application/json' },
      }),
      {
        fixtureSessions: new Map([['fixture', 'user_123']]),
        oauthState: new Map(),
        CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
      },
      { permissionRegistry },
    );
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error, 'cloudflare_permission_pack_unavailable');
  });

  it('uses host-declared default capabilities when no explicit pack or capability is selected', async () => {
    const defaultCapabilityRegistry = {
      async getOAuthPermissionCatalog() {
        return {
          baselineScopes: ['offline_access'],
          defaultPacks: [],
          defaultCapabilities: ['cloudflare.r2'],
          capabilities: [{ id: 'cloudflare.r2', scopes: ['workers-r2.read', 'workers-r2.write'] }],
          packs: [],
        };
      },
      async getActiveGrantedScopes() {
        return [];
      },
    };
    const response = await handleCloudflareConnectionRequest(
      new Request('https://agentsam.example/api/connections/cloudflare/start', {
        headers: { authorization: 'Bearer fixture', accept: 'application/json' },
      }),
      {
        fixtureSessions: new Map([['fixture', 'user_123']]),
        oauthState: new Map(),
        CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
      },
      { permissionRegistry: defaultCapabilityRegistry },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.scopes.includes('workers-r2.read'));
    assert.ok(body.scopes.includes('workers-r2.write'));
    assert.ok(!body.scopes.includes('workers-observability.read'));
  });

  it('supports an explicit full-catalog opt-in without making it a default', async () => {
    const response = await handleCloudflareConnectionRequest(
      new Request('https://agentsam.example/api/connections/cloudflare/start?packs=all', {
        headers: { authorization: 'Bearer fixture', accept: 'application/json' },
      }),
      {
        fixtureSessions: new Map([['fixture', 'user_123']]),
        oauthState: new Map(),
        CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
      },
      { permissionRegistry },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.scopes.includes('catalog.extra.read'));
    assert.ok(body.scopes.includes('d1.write'));
  });

  it('fails closed when no host permission registry is injected', async () => {
    const response = await handleCloudflareConnectionRequest(
      new Request('https://agentsam.example/api/connections/cloudflare/start', {
        headers: { authorization: 'Bearer fixture', accept: 'application/json' },
      }),
      {
        fixtureSessions: new Map([['fixture', 'user_123']]),
        oauthState: new Map(),
        CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
      },
    );
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'cloudflare_permission_registry_unavailable');
  });

  it('consumes callback state and stores only encrypted OAuth tokens', async () => {
    const calls = [];
    const oauthState = new Map([
      ['state_123', {
        ownerId: 'user_123',
        verifier: 'verifier',
        returnTo: '',
        createdAt: Math.floor(Date.now() / 1000),
      }],
    ]);
    const DB = {
      prepare(sql) {
        const statement = {
          sql,
          args: [],
          bind(...args) {
            this.args = args;
            return this;
          },
          async first() {
            return null;
          },
          async run() {
            calls.push({ sql, args: this.args });
            return { success: true };
          },
        };
        return statement;
      },
      async batch(batchStatements) {
        for (const statement of batchStatements) await statement.run();
        return batchStatements.map(() => ({ success: true }));
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_input, init) => {
      const body = new URLSearchParams(init.body);
      assert.equal(body.get('client_secret'), null);
      return new Response(JSON.stringify({
        access_token: 'access-plaintext',
        refresh_token: 'refresh-plaintext',
        account_id: 'abc123abc123abc123abc123abc123ab',
        scope: 'd1.read workers-scripts.write',
        expires_in: 3600,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    try {
      const response = await handleCloudflareConnectionRequest(
        new Request('https://agentsam.example/api/connections/cloudflare/callback?code=code_123&state=state_123'),
        {
          DB,
          oauthState,
          CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
          CLOUDFLARE_OAUTH_CLIENT_SECRET: 'fixture-client-secret-'.padEnd(32, 'x'),
          VAULT_MASTER_KEY: 'fixture-vault-master-'.padEnd(32, 'x'),
        },
        { permissionRegistry },
      );
      assert.equal(response.status, 302);
      assert.equal(
        response.headers.get('location'),
        'https://agentsam.example/settings/integrations?connection=cloudflare&result=connected',
      );
      assert.equal(oauthState.has('state_123'), false);
      const insert = calls.find((call) => call.sql.includes('INSERT INTO user_oauth_tokens'));
      assert.ok(insert, 'expected user_oauth_tokens insert (SSOT)');
      // Encrypted-only: the table has no plaintext token columns.
      assert.ok(!/(^|[^_a-z])(access_token|refresh_token)[^_a-z]|tenant_id|workspace_id|person_uuid/.test(insert.sql.split('VALUES')[0]));
      assert.notEqual(insert.args[3], 'access-plaintext'); // access_token_encrypted
      assert.notEqual(insert.args[4], 'refresh-plaintext'); // refresh_token_encrypted
      assert.ok(insert.args[3] && insert.args[4]);
      assert.equal(calls.some((call) => call.sql.includes('agentsam_cloudflare_connections')), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });


  it('unions newly selected permission packs with previously granted scopes', () => {
    const scopes = unionCloudflareScopes(
      ['d1.read', 'offline_access', 'workers-scripts.read'],
      ['images.write', 'd1.read'],
    );
    assert.deepEqual(scopes, [
      'd1.read', 'offline_access', 'workers-scripts.read', 'images.write',
    ]);
    const metadata = buildCloudflareOAuthStateMetadata({
      scopes,
      selection: { packs: ['create'], capabilities: [], pluginKeys: ['cloudflare-images'] },
      previouslyGrantedScopes: ['d1.read', 'workers-scripts.read'],
    });
    assert.deepEqual(metadata.previously_granted_scopes, ['d1.read', 'workers-scripts.read']);
    assert.ok(metadata.requested_scopes.includes('images.write'));
  });

  it('refuses a reauthorization response that would remove another plugin pack grant', async () => {
    const oauthState = new Map([[
      'state_123',
      {
        ownerId: 'user_123',
        verifier: 'verifier',
        returnTo: '',
        createdAt: Math.floor(Date.now() / 1000),
        metadata: {
          requested_scopes: ['d1.read', 'images.read'],
          selected_account_id: 'abc123abc123abc123abc123abc123ab',
        },
      },
    ]]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_input, init) => {
      const body = new URLSearchParams(init.body);
      assert.equal(body.get('client_secret'), null);
      return new Response(JSON.stringify({
        access_token: 'new-access-token-long-enough',
        refresh_token: 'new-refresh-token-long-enough',
        account_id: 'abc123abc123abc123abc123abc123ab',
        scope: 'images.read',
        expires_in: 3600,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    try {
      const response = await handleCloudflareConnectionRequest(
        new Request('https://agentsam.example/api/connections/cloudflare/callback?code=code_123&state=state_123'),
        {
          oauthState,
          CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
        },
        {
          permissionRegistry: {
            ...permissionRegistry,
            async getActiveGrantedScopes() { return ['d1.read']; },
          },
        },
      );
      assert.equal(response.status, 302);
      const location = new URL(response.headers.get('location'));
      assert.equal(location.searchParams.get('result'), 'error');
      assert.equal(location.searchParams.get('error'), 'cloudflare_existing_permissions_not_preserved');
      assert.equal(oauthState.has('state_123'), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });


  it('narrows granted scopes on an explicit refresh response without adding new permissions', async () => {
    const writes = [];
    let savedGrant = null;
    const env = {
      CLOUDFLARE_OAUTH_CLIENT_ID: 'real-client-id',
      pluginOAuthStore: {
        async saveGrant(input) {
          savedGrant = input;
          return { ok: true, scopes: String(input.scopes).split(' ').filter(Boolean), expiresAt: input.expiresAt };
        },
      },
      DB: {
        prepare(sql) {
          return {
            bind(...args) {
              return {
                async run() {
                  writes.push({ sql, args });
                  return { success: true, meta: { changes: 1 } };
                },
              };
            },
          };
        },
      },
    };
    const result = await refreshCloudflareUserOauthToken(env, 'user_123', {
      account_identifier: 'abc123abc123abc123abc123abc123ab',
      refresh_token_encrypted: 'encrypted-refresh-token',
      scopes: 'offline_access d1.read workers-scripts.read',
    }, {
      decryptUserOauthToken: async () => 'refresh-token',
      fetchImpl: async () => new Response(JSON.stringify({
        access_token: 'new-access-token',
        refresh_token: 'new-refresh-token',
        scope: 'd1.read images.read',
        expires_in: 3600,
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    });
    assert.equal(result.ok, true);
    assert.deepEqual(
      [...result.grantedScopes].sort(),
      ['d1.read'],
    );
    assert.deepEqual(
      String(savedGrant.scopes).split(' ').filter(Boolean).sort(),
      ['d1.read'],
    );
    assert.equal(savedGrant.refreshToken, 'new-refresh-token');
    assert.equal(writes.some(write => write.sql.includes("last_refresh_error_code='scope_downgrade'")), false);
  });
});

it('account-owned auto mode never falls back to a platform API token even with a missing grant',async()=>{
  const env={DB:{},CLOUDFLARE_API_TOKEN:'not-user-token',CLOUDFLARE_ACCOUNT_ID:'platform-account',
    pluginOAuthStore:{resolveAccessToken:async()=>null}};
  const result=await resolveCloudflareCredential({env,ownerId:'account-1'});
  assert.equal(result.status,'authorization_required');
  assert.equal(result.bearerToken,null);
  assert.equal(result.accountId,null);
  const explicitService=await resolveCloudflareCredential({env,authMode:'token'});
  assert.equal(explicitService.source,'api_token');
});
