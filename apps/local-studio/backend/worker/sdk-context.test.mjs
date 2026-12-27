import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSdkContextRequest } from './sdk-context.js';

function dbFixture({ credential = null, account = null, catalog = [], plugins = [], grants = [], tools = [] } = {}) {
  const updates = [];
  const db = {
    prepare(sql) {
      return {
        async all() { return { results: catalog }; },
        bind(...values) {
          return {
            async all() {
              if (sql.includes('FROM v_agentsam_tools_runtime')) {
                assert.equal(values[0], account.id);
                assert.match(sql, /WHERE account_id = \? OR account_id IS NULL/);
                assert.doesNotMatch(sql, /handler_config|endpoint_url|mcp_service_url|SELECT \*/);
                return { results: tools };
              }
              if (sql.includes('FROM agentsam_plugin_installations')) {
                assert.equal(values[0], account.id);
                return { results: plugins };
              }
              if (sql.includes('FROM agentsam_plugin_oauth_grants')) {
                assert.equal(values[0], account.id);
                return { results: grants };
              }
              return { results: [] };
            },
            async first() {
              if (sql.includes('FROM agentsam_api_credentials')) return credential;
              if (sql.includes('FROM accounts')) return account;
              return null;
            },
            async run() {
              updates.push({ sql, values });
              return { success: true };
            },
          };
        },
      };
    },
  };
  return { DB: db, updates };
}

function request(authorization = '', suffix = '') {
  return new Request('https://agentsam.example.test/api/sdk/context' + suffix, {
    headers: authorization ? { authorization } : {},
  });
}

test('native Local Studio session resolves canonical account identity, not auth user id', async () => {
  const env = dbFixture({
    account: { id: 'acct_main', display_name: 'AgentSam Account', email: 'sam@example.test', status: 'active' },
  });
  const response = await handleSdkContextRequest(request('Bearer native-session'), env, {
    resolveSessionUser: async () => ({ id: 'auth_user_1', email: 'sam@example.test', display_name: 'Sam' }),
    resolveAccountIdForUser: async (_db, userId) => {
      assert.equal(userId, 'auth_user_1');
      return 'acct_main';
    },
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.authenticated, true);
  assert.equal(body.auth_type, 'local_studio_session');
  assert.equal(body.user_id, 'auth_user_1');
  assert.equal(body.account_id, 'acct_main');
  assert.equal(body.owner_account_id, 'acct_main');
  assert.deepEqual(body.tokenPermissions, ['*']);
  assert.equal(body.account.email, 'sam@example.test');
  assert.equal(body.account.user_id, 'auth_user_1');
  assert.equal(body.user.email, 'sam@example.test');
});

test('account API key resolves its account and only its granted capabilities', async () => {
  const key = 'aak_context_fixture';
  const env = dbFixture({
    credential: {
      id: 'aak_row_1',
      account_id: 'acct_main',
      prefix: 'aak_context',
      authority_type: 'delegated',
      client_type: 'cli',
      subject_type: 'account',
      subject_id: 'acct_main',
      scopes_json: '["terminal.read","repository.read"]',
      expires_at_unix: null,
      revoked_at_unix: null,
    },
    account: { id: 'acct_main', display_name: 'AgentSam Account', email: 'sam@example.test', status: 'active' },
  });
  const response = await handleSdkContextRequest(request('Bearer ' + key), env, {
    resolveSessionUser: async () => null,
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.auth_type, 'api_key');
  assert.equal(body.account_id, 'acct_main');
  assert.deepEqual(body.tokenPermissions, ['terminal.read', 'repository.read']);
  assert.equal(body.credential.id, 'aak_row_1');
  assert.equal(env.updates.length, 1);
});

test('service credentials are not promoted to interactive account identity', async () => {
  const env = dbFixture();
  const response = await handleSdkContextRequest(request('Bearer brk_service_fixture'), env, {
    resolveSessionUser: async () => null,
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'service_credential_is_not_account_identity');
});

test('missing or invalid account credentials are rejected', async () => {
  const env = dbFixture();
  const response = await handleSdkContextRequest(request('Bearer aak_missing_fixture'), env, {
    resolveSessionUser: async () => null,
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'invalid_account_credential');
});

test('scope catalog is readable with an account API credential and does not enlarge its granted scopes', async () => {
  const env = dbFixture({
    credential: { id:'cred', account_id:'acct_main', prefix:'aak_fixture', authority_type:'delegated',
      client_type:'cli', subject_type:'account', subject_id:'acct_main', scopes_json:'["memory.read"]' },
    account: { id:'acct_main', status:'active' },
    catalog:[{capability_key:'memory.read'},{capability_key:'memory.write'}],
  });
  const response = await handleSdkContextRequest(request('Bearer aak_fixture','?include=capabilities'), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.tokenPermissions, ['memory.read']);
  assert.equal(body.capability_catalog.state, 'verified');
  assert.equal(body.capability_catalog.capabilities.length, 2);
  assert.equal(body.provider_inventory.state, 'not_requested_by_authority');
  assert.equal(body.tool_catalog.state, 'not_requested_by_authority');
});

test('account-wide provider metadata is account scoped and excludes secret fields', async () => {
  const env = dbFixture({
    account:{id:'acct_main',status:'active'},
    catalog:[{capability_key:'memory.read'}],
    tools:[{id:'tool_1',tool_key:'memory_search',is_global:0,is_active:1,handler_config:'SECRET_TOOL_CONFIG'}],
    plugins:[{id:'plg_1',plugin_key:'provider',provider_key:'provider',installation_id:'install_1',
      is_enabled:1,setup_status:'connected',health_status:'healthy',secret_ref:'SECRET_REF',config_json:'{"secret":"SECRET_CONFIG"}'}],
    grants:[{plugin_id:'plg_1',installation_id:'install_1',provider_key:'provider',
      scopes_json:'["resource.read"]',credentials_ciphertext:'SECRET_CIPHER'}],
  });
  const response = await handleSdkContextRequest(request('Bearer session','?include=capabilities'), env,{
    resolveSessionUser: async()=>({id:'user_1'}),
    resolveAccountIdForUser: async()=> 'acct_main',
  });
  const body = await response.json();
  assert.equal(body.provider_inventory.state,'observed');
  assert.equal(body.tool_catalog.state,'observed');
  assert.equal(body.tool_catalog.tools[0].tool_key,'memory_search');
  assert.equal(body.provider_inventory.installations[0].enabled,true);
  assert.deepEqual(body.provider_inventory.grants[0].scopes,['resource.read']);
  assert.doesNotMatch(JSON.stringify(body), /SECRET_REF|SECRET_CONFIG|SECRET_CIPHER|SECRET_TOOL_CONFIG/);
});

test('account email and user email stay aligned to their own rows', async () => {
  const env = dbFixture({
    account: { id: 'acct_main', display_name: 'InnerAnimal', email: 'info@inneranimals.com', status: 'active' },
  });
  const response = await handleSdkContextRequest(request('Bearer fixture-session'), env, {
    resolveSessionContext: async () => ({
      user: { id: 'auth_user_1', email: 'sam@example.test', display_name: 'Sam' },
      session: { id: 'auth_sess_1', user_id: 'auth_user_1', account_id: 'acct_main', type: 'desktop', expires_at: 9999999999, email: 'stale-snapshot@example.test' },
    }),
    resolveAccountIdForUser: async (_db, userId, selectedAccountId) => {
      assert.equal(userId, 'auth_user_1');
      assert.equal(selectedAccountId, 'acct_main');
      return selectedAccountId;
    },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.account.id, 'acct_main');
  assert.equal(body.account.email, 'info@inneranimals.com');
  assert.equal(body.account.display_name, 'InnerAnimal');
  assert.equal(body.account.user_id, 'auth_user_1');
  assert.equal(body.user.email, 'sam@example.test');
  assert.equal(body.email, 'sam@example.test');
  assert.equal(body.session.id, 'auth_sess_1');
  assert.equal(body.session.source, 'auth_sessions');
  assert.equal(body.session.user_id, 'auth_user_1');
  assert.equal(body.session.account_id, 'acct_main');
});

test('api-key authority returns account email with session and user null', async () => {
  const env = dbFixture({
    credential: {
      id: 'aak_row_1', account_id: 'acct_main', prefix: 'aak_context',
      authority_type: 'delegated', client_type: 'cli', subject_type: 'account',
      subject_id: 'acct_main', scopes_json: '["terminal.read"]',
      expires_at_unix: null, revoked_at_unix: null,
    },
    account: { id: 'acct_main', display_name: 'InnerAnimal', email: 'info@inneranimals.com', status: 'active' },
  });
  const response = await handleSdkContextRequest(request('Bearer aak_context_fixture'), env, {
    resolveSessionUser: async () => null,
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.account.email, 'info@inneranimals.com');
  assert.equal(body.account.user_id, null);
  assert.equal(body.user, null);
  assert.equal(body.session, null);
  assert.equal(body.email, 'info@inneranimals.com');
});


test('SDK context resolves an explicit selected account through the verified session membership and fails closed otherwise', async () => {
  const env = dbFixture({ account: { id: 'acct_shared', status: 'active' } });
  const session = { user: { id: 'auth_user_1' }, session: { id: 'session_1', account_id: 'acct_default' } };
  const resolveAccountIdForUser = async (_db, userId, selected) => {
    assert.equal(userId, 'auth_user_1');
    return selected === 'acct_shared' ? selected : null;
  };
  const req = request('Bearer native-session');
  req.headers.set('x-agentsam-account', 'acct_shared');
  const selected = await handleSdkContextRequest(req, env, { resolveSessionContext: async () => session, resolveAccountIdForUser });
  assert.equal(selected.status, 200);
  assert.equal((await selected.json()).account_id, 'acct_shared');
  req.headers.set('x-agentsam-account', 'acct_other');
  const denied = await handleSdkContextRequest(req, env, { resolveSessionContext: async () => session, resolveAccountIdForUser });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, 'account_membership_unavailable');
});

test('SDK account selector cannot redirect an API key to another account', async () => {
  const env = dbFixture({ credential: { id:'cred', account_id:'acct_main', prefix:'aak_fixture',
    authority_type:'delegated', client_type:'cli', subject_type:'account', subject_id:'acct_main', scopes_json:'["terminal.read"]' },
    account: { id:'acct_main', status:'active' } });
  const req = request('Bearer aak_fixture');
  req.headers.set('x-agentsam-account', 'acct_other');
  const response = await handleSdkContextRequest(req, env);
  assert.equal(response.status, 403);
  assert.equal(env.updates.length, 0);
});

test('ASRust probes use authenticated identity and expose readiness only', async () => {
  const env = dbFixture({account:{id:'acct_main',status:'active'}});
  const calls = [];
  env.ASRUST = {fetch: async (url, options) => {
    calls.push(url);
    if (url.endsWith('/v1/auth/check')) {
      assert.equal(options.headers.authorization, 'Bearer aak_probe_fixture');
      return Response.json({principal:{credential_id:'cred',account_id:'acct_main',
        subject_type:'account', subject_id:'acct_main',scopes:['kms.encrypt','kms.*','*']}});
    }
    assert.equal(url, 'https://auth.internal/health');
    assert.equal(options.headers, undefined);
    return Response.json({project:'asrust',status:'ok',kms:{status:'configured',root:'DO_NOT_EXPOSE'}});
  }};
  const result = await handleSdkContextRequest(request('Bearer aak_probe_fixture','?probe=asrust'),env);
  assert.equal(result.status,200);
  const body=await result.json();
  assert.deepEqual(calls,['https://auth.internal/v1/auth/check','https://auth.internal/health']);
  assert.deepEqual(body.cryptographic_authority,{source:'asrust',binding_state:'responded',
    kms_state:'configured',explicit_kms_scopes:['kms.encrypt'],operations_verified:false});
  assert.doesNotMatch(JSON.stringify(body),/DO_NOT_EXPOSE|aak_probe_fixture/);
});

test('invalid ASRust credentials never reach readiness probe or local fallback', async () => {
  const env=dbFixture({account:{id:'acct_main',status:'active'}});
  let count=0;
  env.ASRUST={fetch:async(url)=>{count++;assert.match(url,/\/v1\/auth\/check$/);return new Response(null,{status:401});}};
  const response=await handleSdkContextRequest(request('Bearer aak_revoked_fixture','?probe=asrust'),env);
  assert.equal(response.status,401);
  assert.equal(count,1);
});

test('session wildcard does not confer exact KMS scopes; degraded binding stays unknown', async () => {
  const env=dbFixture({account:{id:'acct_main',status:'active'}});
  env.ASRUST={fetch:async()=>{throw new Error('offline');}};
  const response=await handleSdkContextRequest(request('Bearer session','?probe=asrust'),env,{
    resolveSessionUser:async()=>({id:'user_1'}),resolveAccountIdForUser:async()=> 'acct_main',
  });
  const body=await response.json();
  assert.deepEqual(body.cryptographic_authority,{source:'auth_sessions',binding_state:'unavailable',
    kms_state:'unknown',explicit_kms_scopes:[],operations_verified:false});
});
