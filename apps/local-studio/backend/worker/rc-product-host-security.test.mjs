import test from 'node:test';
import assert from 'node:assert/strict';
import app from '../../agentsam.app.json' with {type:'json'};
import { handleAgentSamRcProduct, isAccountOwnedOAuthSchemaReady } from './rc-product-host.js';
const origin=app.hosts.find(h=>h.role==='production').origin;
test('public RC routes fail closed without configured security; retired endpoints cannot fall through',async()=>{
  for(const path of ['/.well-known/openid-configuration','/.well-known/oauth-authorization-server','/oauth/mcp/token']){
    const r=await handleAgentSamRcProduct(new Request(origin+path),{}, {});
    assert.equal(r.status,503,path);
  }
  for(const path of ['/mcp','/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp']){
    assert.equal(await handleAgentSamRcProduct(new Request(origin+path),{},{}),null,path);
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
    ['id', 'client_id', 'owner_account_id'],
    ['id', 'client_id', 'user_id', 'account_id', 'client_pk', 'resource_id'],
  );
  const missingRegistrant = schemaDb(
    ['id', 'client_id', 'owner_account_id'],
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
