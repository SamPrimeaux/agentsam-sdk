import test from 'node:test';
import assert from 'node:assert/strict';
import app from '../../agentsam.app.json' with {type:'json'};
import { handleAgentSamRcProduct, isAccountOwnedOAuthSchemaReady } from './rc-product-host.js';
const origin=app.hosts.find(h=>h.role==='production').origin;
test('public RC routes fail closed without configured security; retired endpoints cannot fall through',async()=>{
  for(const path of ['/mcp','/.well-known/openid-configuration','/.well-known/oauth-authorization-server','/oauth/mcp/token']){
    const r=await handleAgentSamRcProduct(new Request(origin+path),{}, {});
    assert.equal(r.status,503,path);
  }
  for(const path of ['/oauth/mcp/connect','/mcp-oauth/authorize','/mcp-oauth/token','/mcp-oauth/register']){
    assert.equal((await handleAgentSamRcProduct(new Request(origin+path),{},{})).status,410,path);
  }
  assert.equal(await handleAgentSamRcProduct(new Request(origin+'/not-rc'),{},{}),null);
  assert.equal(await handleAgentSamRcProduct(new Request('https://independent.example.test/mcp'),{},{}),null);
});

function schemaDb(clientColumns, authorizationColumns, ownerExists = true) {
  return {
    prepare(sql) {
      if (sql.includes('FROM accounts')) {
        return { bind: () => ({ first: async () => ownerExists ? { id: 'system_dcr' } : null }) };
      }
      return {
        all: async () => ({
          results: [
            { name: 'oauth_clients', sql: `CREATE TABLE oauth_clients (${clientColumns.map((name) => name + ' TEXT').join(',')})` },
            { name: 'oauth_authorizations', sql: `CREATE TABLE oauth_authorizations (${authorizationColumns.map((name) => name + ' TEXT').join(',')})` },
          ],
        }),
      };
    },
  };
}

test('RC issuer requires account-owned OAuth tables and refuses the legacy tenant schema', async () => {
  const legacy = schemaDb(
    ['id', 'client_id', 'owner_account_id', 'tenant_id'],
    ['id', 'client_id', 'user_id', 'tenant_id', 'account_id', 'client_pk', 'resource_id'],
  );
  const ready = schemaDb(
    ['id', 'client_id', 'owner_account_id', 'cimd_auth_metadata_json', 'private_key_jwt'],
    ['id', 'client_id', 'user_id', 'account_id', 'client_pk', 'resource_id'],
  );
  const missingRegistrant = schemaDb(
    ['id', 'client_id', 'owner_account_id', 'cimd_auth_metadata_json', 'private_key_jwt'],
    ['id', 'client_id', 'user_id', 'account_id', 'client_pk', 'resource_id'],
    false,
  );
  assert.equal(await isAccountOwnedOAuthSchemaReady(legacy), false);
  assert.equal(await isAccountOwnedOAuthSchemaReady(ready), true);
  assert.equal(await isAccountOwnedOAuthSchemaReady(missingRegistrant), false);

  const response = await handleAgentSamRcProduct(
    new Request(origin + '/.well-known/openid-configuration'),
    { DB: legacy, VAULT_MASTER_KEY: 'x'.repeat(64) },
    {},
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'authorization_service_unavailable' });
});

test('manifest declares canonical OAuth/OIDC routes and labels obsolete paths retired without advertising a second issuer', () => {
  const expected = {
    'mcp.endpoint': '/mcp',
    'mcp.oauth.authorization_server_metadata': '/.well-known/oauth-authorization-server',
    'mcp.oauth.openid_configuration': '/.well-known/openid-configuration',
    'mcp.oauth.protected_resource_metadata': '/.well-known/oauth-protected-resource/mcp',
    'mcp.oauth.protected_resource_metadata_root': '/.well-known/oauth-protected-resource',
    'mcp.oauth.jwks': '/.well-known/jwks.json',
    'mcp.oauth.register': '/oauth/mcp/register',
    'mcp.oauth.authorize': '/oauth/mcp/authorize',
    'mcp.oauth.token': '/oauth/mcp/token',
    'mcp.oauth.revoke': '/oauth/mcp/revoke',
    'mcp.oauth.userinfo': '/oauth/mcp/userinfo',
    'mcp.oauth.consent': '/oauth/mcp/consent',
  };
  for (const [id, path] of Object.entries(expected)) {
    assert.equal(app.routes[id].path, path, id);
    assert.notEqual(app.routes[id].status, 'retired', id);
  }
  for (const [id, route] of Object.entries(app.routes).filter(([id]) => id.startsWith('mcp.oauth.legacy.') || id === 'mcp.oauth.connect')) {
    assert.equal(route.status, 'retired', id);
    assert.ok(expected[route.replacement_route_id], id);
  }
  assert.equal(app.name, 'AgentSam');
  assert.equal(app.id, 'local-studio');
  assert.equal(app.integrations?.cloudflare_access?.external_evaluation, undefined);
});

test('ready DDL may be reused, but registrant state stays authoritative and failures are not cached', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let ownerActive = true, schemaReady = false, schemaQueries = 0, ownerQueries = 0;
  const db = {
    prepare(sql) {
      if (sql.includes('FROM accounts')) return { bind: () => ({ first: async () => { ownerQueries++; return ownerActive ? { id: 'system_dcr' } : null; } }) };
      assert.match(sql, /LIMIT 2/);
      return { all: async () => {
        schemaQueries++;
        return { results: [
          { name: 'oauth_clients', sql: schemaReady ? 'owner_account_id cimd_auth_metadata_json private_key_jwt' : 'tenant_id' },
          { name: 'oauth_authorizations', sql: 'account_id client_pk resource_id' },
        ] };
      } };
    },
  };
  assert.equal(await isAccountOwnedOAuthSchemaReady(db), false);
  schemaReady = true;
  assert.equal(await isAccountOwnedOAuthSchemaReady(db), true);
  assert.equal(await isAccountOwnedOAuthSchemaReady(db), true);
  assert.equal(schemaQueries, 2);
  ownerActive = false;
  assert.equal(await isAccountOwnedOAuthSchemaReady(db), false);
  assert.equal(ownerQueries, 4);
  ownerActive = true;
  schemaReady = false;
  now += 30_001;
  assert.equal(await isAccountOwnedOAuthSchemaReady(db), false);
  assert.equal(schemaQueries, 3, 'expired DDL proof is revalidated');
});
