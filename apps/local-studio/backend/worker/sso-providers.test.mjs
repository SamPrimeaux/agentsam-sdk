import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createSsoProviders, handleSsoSettings, verifySsoDomain } from './sso-providers.js';
const origin = 'https://studio.example.test';
const issuer = 'https://idp.example.test';
const proof = 'agentsam-sso=' + 'a'.repeat(64);
function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY, status TEXT);
    CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT);
    CREATE TABLE agentsam_service_registry(service_name TEXT PRIMARY KEY,label TEXT,kind TEXT,metadata_json TEXT,updated_at INTEGER);
    CREATE TABLE user_secrets(id TEXT PRIMARY KEY,account_id TEXT,secret_name TEXT,service_name TEXT,secret_value_encrypted TEXT,
      metadata_json TEXT,is_active INTEGER,expires_at INTEGER);
    CREATE TABLE oauth_providers(id TEXT PRIMARY KEY,name TEXT,display_name TEXT,client_id TEXT,client_secret_encrypted TEXT,
      auth_url TEXT,token_url TEXT,user_info_url TEXT,scopes TEXT,is_enabled INTEGER,created_at INTEGER,updated_at INTEGER,vault_client_secret_id TEXT,redirect_uris TEXT);
    INSERT INTO accounts VALUES ('a','active'),('b','active');
    INSERT INTO account_memberships VALUES ('a','alice','owner','active'),('a','guest','member','active'),('b','bob','owner','active');
    INSERT INTO user_secrets VALUES ('legacy','b','legacy','identity_sso','cipher','{}',1,NULL);
    INSERT INTO oauth_providers VALUES ('old','old','Legacy','old','','https://legacy.example.test/authorize','https://legacy.example.test/token',
      'https://legacy.example.test/userinfo','[]',1,0,0,'legacy','[]');
  `);
  sqlite.exec(readFileSync(new URL('../migrations/1505_identity_sso_trust.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      const binding = (...args) => ({ first: async () => statement.get(...args) ?? null,
        all: async () => ({ results: statement.all(...args) }), run: async () => statement.run(...args) });
      return { ...binding(), bind: binding };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { for (const statement of statements) await statement.run(); sqlite.exec('COMMIT'); }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const env = { DB: db };
  let allowDns = true, denyProof = false, saved = 0;
  const fetchImpl = async input => {
    const url = new URL(input);
    if (url.hostname === 'cloudflare-dns.com') {
      if (url.searchParams.get('type') === 'TXT') {
        const row = sqlite.prepare('SELECT domain,challenge FROM identity_sso_trust WHERE account_id = ?').get('a');
        return Response.json({ Status: 0, Answer: allowDns && row ? [{name: '_agentsam-sso.' + row.domain + '.', type: 16, data: JSON.stringify(row.challenge)}] : [] });
      }
      return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{type: 1, data: '93.184.216.34'}] : [] });
    }
    assert.equal(url.toString(), issuer + '/.well-known/openid-configuration');
    return Response.json({ issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
      userinfo_endpoint: issuer + '/userinfo', jwks_uri: issuer + '/jwks', id_token_signing_alg_values_supported: ['RS256'],
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_post', 'none'] });
  };
  const decryptSecret = async (_env, row, accountId) => { assert.equal(row.account_id, accountId); return 'fixture-secret'; };
  const call = (body, { userId = 'alice', accountId = 'a', from = origin } = {}) => handleSsoSettings(
    new Request(origin + '/api/settings/identity/sso', body ? { method: 'POST', headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    env, { userId, accountId, fetchImpl, decryptSecret, stepUp: async () => denyProof ? { status: 409, body: {ok:false,error:'passkey_required'} } : null,
      saveSecret: async id => { saved++; sqlite.prepare('INSERT INTO user_secrets VALUES (?,?,?,?,?,?,1,NULL)').run(id, accountId, id,'identity_sso','cipher','{}'); return id; } });
  return { sqlite, call, env, decryptSecret, setDns: value => { allowDns = value; }, setProof: value => { denyProof = value; }, saved: () => saved };
}
const draft = { action: 'create', label: 'Workspace', domain: 'example.test', issuer, clientId: 'client', clientSecret: 'fixture-secret' };
test('SSO setup is account scoped and disabled until domain verification and explicit enable', async () => {
  const f = fixture(), publicProviders = createSsoProviders(f.env, f.decryptSecret);
  assert.deepEqual(await publicProviders.list(), []);
  assert.equal(await publicProviders.load('old'), null);
  assert.equal((await f.call(draft,{ userId:'guest' })).status,403);
  assert.equal((await f.call(draft,{ from:'https://wrong.test' })).status,403);
  f.setProof(true);
  assert.equal((await f.call(draft)).status,409);
  assert.equal(f.saved(),0);
  f.setProof(false);
  const created = await f.call(draft);
  assert.equal(created.status,201);
  const { id } = await created.json();
  const settings = await (await f.call()).json();
  assert.equal(settings.providers[0].id,id);
  assert.equal(settings.providers[0].is_enabled,0);
  assert.equal(JSON.stringify(settings).includes('fixture-secret'),false);
  assert.deepEqual((await (await f.call(undefined,{ userId:'bob',accountId:'b' })).json()).providers,[]);
  assert.equal((await f.call({action:'enable',id})).status,409);
  assert.equal((await f.call({action:'verify',id},{userId:'bob',accountId:'b'})).status,404);
  f.setDns(false);
  assert.equal((await f.call({action:'verify',id})).status,409);
  f.setDns(true);
  assert.equal((await f.call({action:'verify',id})).status,200);
  assert.deepEqual(await publicProviders.list(), []);
  assert.equal((await f.call({action:'enable',id})).status,200);
  assert.deepEqual(await publicProviders.list(),[{id,label:'Workspace'}]);
  assert.equal((await publicProviders.load(id)).domain,'example.test');
  f.sqlite.prepare('UPDATE user_secrets SET account_id = ? WHERE id = ?').run('b',id);
  assert.equal(await publicProviders.load(id),null);
  assert.deepEqual(await publicProviders.list(),[]);
  f.sqlite.prepare('UPDATE user_secrets SET account_id = ? WHERE id = ?').run('a',id);
  assert.equal((await f.call({action:'disable',id})).status,200);
  assert.equal(await publicProviders.load(id),null);
});
test('DNS verification requires exact TXT name, value and type', async () => {
  for (const record of [
    {name:'_agentsam-sso.other.test.',type:16,data:JSON.stringify(proof)},
    {name:'_agentsam-sso.example.test.',type:5,data:JSON.stringify(proof)},
    {name:'_agentsam-sso.example.test.',type:16,data:'"wrong"'},
  ]) assert.equal(await verifySsoDomain('example.test',proof,async()=>Response.json({Status:0,Answer:[record]})),false);
  assert.equal(await verifySsoDomain('example.test',proof,async()=>Response.json({Status:0,Answer:[{name:'_agentsam-sso.example.test.',type:16,data:JSON.stringify(proof)}]})),true);
});

test('public client is explicitly selected, DNS-verified and never gets a Vault secret', async () => {
  const f = fixture(), providers = createSsoProviders(f.env, f.decryptSecret);
  const created = await f.call({ ...draft, publicClient: true, clientSecret: '' });
  assert.equal(created.status,201);
  const { id } = await created.json();
  assert.equal(f.saved(),0);
  assert.equal((await f.call({action:'verify',id})).status,200);
  assert.equal((await f.call({action:'enable',id})).status,200);
  const def = await providers.load(id);
  assert.equal(def.clientSecret,null);
  assert.equal(def.tokenAuthMethod,'none');
  assert.equal(def.redirectUri,origin + '/api/oauth/sso/' + id + '/callback');
});
