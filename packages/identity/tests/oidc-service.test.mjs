import assert from 'node:assert/strict';
import test from 'node:test';
import { createOidcService } from '../src/oauth/oidc-service.js';

const issuer = 'https://issuer.example.test';
const resource = 'https://resource.example.test/mcp';
const keyPair = await crypto.subtle.generateKey({
  name:'RSASSA-PKCS1-v1_5', modulusLength:2048,
  publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'
},true,['sign','verify']);
const jwk = {...await crypto.subtle.exportKey('jwk',keyPair.publicKey),kid:'test-active',alg:'RS256',use:'sig'};
const grant = {issuer, resource,subject:'user-1',accountId:'account-2',clientId:'client-3',
  scopes:['openid','profile','email'],tokenType:'access',expiresAt:1700000600,revoked:false,
  nonce:'original-authorization-nonce',authTime:1699999900};
const opts = {
  issuer,resource,authorizationEndpoint:issuer+'/authorize',tokenEndpoint:issuer+'/token',
  userinfoEndpoint:issuer+'/userinfo',jwksUri:issuer+'/jwks',
  signingKey:keyPair.privateKey,activeKid:jwk.kid,publicJwks:{keys:[jwk]},
  now:()=>1700000000,
  verifyAccessToken:async token => token === 'valid-access' ? grant : null,
  loadProfile:async ({subject,accountId})=>({subject,accountId,name:'Example User',email:'example@example.test',emailVerified:false})
};
const service = await createOidcService(opts);
const request = token => new Request(opts.userinfoEndpoint,{headers:{authorization:'Bearer '+token}});
const decode = part => JSON.parse(Buffer.from(part,'base64url').toString('utf8'));

test('publishes configured issuer, endpoints and signing key without private material',()=>{
  assert.equal(service.discovery().issuer,issuer);
  assert.equal(service.discovery().userinfo_endpoint,opts.userinfoEndpoint);
  assert.deepEqual(service.discovery().scopes_supported,['openid','profile','email']);
  assert.equal(service.jwks().keys[0].kid,jwk.kid);
  assert.equal(service.jwks().keys[0].d,undefined);
  assert.equal(service.jwks().keys[0].key_ops,undefined);
});
test('signs client-audience ID token from redeemed grant context, retaining nonce and auth time',async()=>{
  const jwt = await service.issueIdToken(grant);
  const [h,p,s] = jwt.split('.');
  assert.deepEqual(decode(h),{alg:'RS256',typ:'JWT',kid:jwk.kid});
  assert.deepEqual(decode(p),{iss:issuer,sub:'user-1',aud:'client-3',iat:1700000000,exp:1700000300,
    nonce:'original-authorization-nonce',auth_time:1699999900});
  assert.equal(await crypto.subtle.verify('RSASSA-PKCS1-v1_5',keyPair.publicKey,Buffer.from(s,'base64url'),new TextEncoder().encode(h+'.'+p)),true);
});
test('does not issue ID tokens without openid and rejects cross-resource grant context',async()=>{
  assert.equal(await service.issueIdToken({...grant,scopes:['terminal.read']}),null);
  await assert.rejects(service.issueIdToken({...grant,resource:'https://wrong.example.test/mcp'}),/oidc_invalid_grant_context/);
  await assert.rejects(service.issueIdToken({...grant,issuer:'https://wrong.example.test'}),/oidc_invalid_grant_context/);
});
test('UserInfo uses verified grant identity, not client parameters, and never invents email verification',async()=>{
  const res = await service.userinfo(request('valid-access'));
  assert.equal(res.status,200);
  assert.deepEqual(await res.json(),{sub:'user-1',name:'Example User',email:'example@example.test',email_verified:false});
  assert.equal(res.headers.get('cache-control'),'no-store');
  const unknown = await createOidcService({...opts,loadProfile:async()=>({subject:grant.subject,accountId:grant.accountId,email:'example@example.test'})});
  assert.deepEqual(await (await unknown.userinfo(request('valid-access'))).json(),{sub:'user-1',email:'example@example.test'});
});
test('UserInfo rejects unknown, expired, revoked, cross-resource and non-access tokens',async()=>{
  assert.equal((await service.userinfo(request('invalid'))).status,401);
  for(const changes of [{expiresAt:1700000000},{revoked:true},{resource:'https://wrong.example.test/mcp'},{issuer:'https://wrong.example.test'},{tokenType:'id'}]){
    const s = await createOidcService({...opts,verifyAccessToken:async()=>({...grant,...changes})});
    assert.equal((await s.userinfo(request('valid-access'))).status,401);
  }
});
test('UserInfo rejects missing openid and mismatched profile ownership; filters optional claims',async()=>{
  const insufficient = await createOidcService({...opts,verifyAccessToken:async()=>({...grant,scopes:['terminal.read']})});
  assert.equal((await insufficient.userinfo(request('valid-access'))).status,403);
  const minimal = await createOidcService({...opts,verifyAccessToken:async()=>({...grant,scopes:['openid']})});
  assert.deepEqual(await (await minimal.userinfo(request('valid-access'))).json(),{sub:'user-1'});
  const wrong = await createOidcService({...opts,loadProfile:async()=>({subject:'another-user',accountId:grant.accountId})});
  assert.equal((await wrong.userinfo(request('valid-access'))).status,401);
});
test('fails closed if the published JWKS does not match the signing key',async()=>{
  const wrong = await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  await assert.rejects(createOidcService({...opts,signingKey:wrong.privateKey}),/oidc_signing_key_mismatch/);
  await assert.rejects(createOidcService({...opts,activeKid:'absent'}),/oidc_active_key_missing/);
});
test('publishes prior verification key for rotation but signs using the active key',async()=>{
  const previous = await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const previousJwk = {...await crypto.subtle.exportKey('jwk',previous.publicKey),kid:'previous'};
  const s = await createOidcService({...opts,publicJwks:{keys:[previousJwk,jwk]}});
  assert.deepEqual(s.jwks().keys.map(k=>k.kid),['previous','test-active']);
  assert.equal(decode((await s.issueIdToken(grant)).split('.')[0]).kid,'test-active');
});
