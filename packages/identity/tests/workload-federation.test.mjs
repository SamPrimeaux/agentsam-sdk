import test from 'node:test';
import assert from 'node:assert/strict';
import { generateIssuerSigningKey, importIssuerSigningKey } from '../src/oauth/issuer-keys.js';
import { readClientAssertion, verifyRsaJwtSignature } from '../src/oauth/client-assertion.js';
import { createWorkloadTokenExchange, TOKEN_EXCHANGE_GRANT, ACCESS_TOKEN_TYPE, JWT_TOKEN_TYPE } from '../src/oauth/workload-federation.js';
import { createWorkloadIdentityClient, createOpenAIWorkloadTokenProvider } from '../src/oauth/workload-client.js';

const issuer='https://agentsam.example.test', github='https://token.actions.githubusercontent.com', google='https://accounts.google.com';
const t=1_890_000_000, now=()=>t, providerAudience='example-workload-exchange';
const agent=await importIssuerSigningKey(await generateIssuerSigningKey({kid:'agent'}));
const external=await importIssuerSigningKey(await generateIssuerSigningKey({kid:'provider'}));
const wrong=await importIssuerSigningKey(await generateIssuerSigningKey({kid:'wrong'}));
const baseGithub={iss:github,sub:'repo:example/project:ref:refs/heads/main',aud:providerAudience,iat:t-10,exp:t+120,jti:'unique-github-jti',repository_id:'101',repository_owner_id:'5'};
const baseGoogle={iss:google,sub:'111111111111111111111',azp:'111111111111111111111',email:'vm@example.iam.gserviceaccount.com',email_verified:true,aud:providerAudience,iat:t-300,exp:t+1200};
const githubRule={issuer:github,subject:baseGithub.sub,audience:providerAudience,claims:{repository_id:'101',repository_owner_id:'5'},
  accountId:'acct1',parentCredentialId:'root1',subjectType:'repo',subjectId:'repo1',scopes:['repo.read'],ttlSeconds:300};
const googleRule={issuer:google,subject:baseGoogle.sub,audience:providerAudience,claims:{email:baseGoogle.email},accountId:'acct2',parentCredentialId:'root2',
  subjectType:'instance',subjectId:'i2',scopes:['terminal.read'],ttlSeconds:120};
const outboundRule={accountId:'acct1',credentialId:'root1',subject:'workload:geaux',audience:'openai-audience',ttlSeconds:300};
const token=async (claims,key=external,header={})=>{
  const input=Buffer.from(JSON.stringify({alg:'RS256',kid:'provider',...header})).toString('base64url')+'.'+Buffer.from(JSON.stringify(claims)).toString('base64url');
  return input+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key.signingKey,Buffer.from(input))).toString('base64url');
};
const inboundRequest=subject_token=>({grant_type:TOKEN_EXCHANGE_GRANT,subject_token,subject_token_type:JWT_TOKEN_TYPE,requested_token_type:ACCESS_TOKEN_TYPE,audience:issuer});
const outboundRequest=overrides=>({grant_type:TOKEN_EXCHANGE_GRANT,subject_token:'brk_test',subject_token_type:ACCESS_TOKEN_TYPE,requested_token_type:JWT_TOKEN_TYPE,audience:outboundRule.audience,...overrides});
function build(over={}) {
  const consumes=new Set(), calls=[], urls=[];
  const exchange=createWorkloadTokenExchange({issuer,...agent,inbound:[githubRule,googleRule],outbound:[outboundRule],now,
    async authenticateService(s){ return s==='brk_test'?{id:'root1',accountId:'acct1',expiresAtUnix:t+200}:null; },
    async fetchJwks(url){ urls.push(url); return external.publicJwks; },
    async consumeAssertion(x){ if(consumes.has(x.digest))return false;consumes.add(x.digest);return true; },
    async mintDelegatedCredential(input){ calls.push(input);return {secret_once:'brk_issued',scopes:input.scopes,expires_at_unix:Math.min(t+input.ttlSeconds,input.absoluteExpirationCeiling)}; },
    ...over});
  return {exchange,calls,urls};
}

test('outbound claims derive from the verified principal and mapping; expiry is narrowed and JWKS verifies',async()=>{
  const {exchange}=build();
  const out=await exchange(outboundRequest());
  assert.equal(out.expires_in,200);
  const parsed=readClientAssertion(out.access_token);
  assert.deepEqual({...parsed.claims,jti:'id'},{iss:issuer,aud:'openai-audience',sub:'workload:geaux',iat:t,exp:t+200,jti:'id',token_use:'workload'});
  assert.equal(await verifyRsaJwtSignature(parsed,agent.publicJwks),true);
  await assert.rejects(verifyRsaJwtSignature(parsed,external.publicJwks));
  for(const params of [{subject_token:'aak_user'},{subject_token:'brk_wrong'},{audience:issuer},{audience:'wrong'},{scope:'repo.read'},{account_id:'acct2'}])
    await assert.rejects(exchange(outboundRequest(params)));
  await assert.rejects(build({authenticateService:async()=>({id:'root1',accountId:'acct2',expiresAtUnix:null})}).exchange(outboundRequest()),/not authorized/);
  await assert.rejects(build({authenticateService:async()=>({id:'root1',accountId:'acct1',expiresAtUnix:t})}).exchange(outboundRequest()),/not authorized/);
});

test('GitHub assertion only maps to the configured repo/account, scope, TTL and consumes once atomically',async()=>{
  const {exchange,calls,urls}=build();
  const jwt=await token(baseGithub), p=inboundRequest(jwt);
  const out=await exchange(p);
  assert.equal(out.issued_token_type,ACCESS_TOKEN_TYPE);assert.equal(out.expires_in,120);
  assert.deepEqual(calls[0],{accountId:'acct1',parentCredentialId:'root1',scopes:['repo.read'],subjectType:'repo',subjectId:'repo1',ttlSeconds:120,absoluteExpirationCeiling:t+120,name:'Federated workload'});
  assert.deepEqual(urls,['https://token.actions.githubusercontent.com/.well-known/jwks']);
  await assert.rejects(exchange(p),/not authorized/);
  assert.equal(calls.length,1);
});

test('GitHub invalid issuer, subject, aud, id, jti, expiry, signature and requested scope all deny before mint',async()=>{
  const {exchange,calls,urls}=build();
  for(const changes of [{iss:issuer},{sub:'repo:other/project'},{aud:'wrong'},{aud:[providerAudience,'other']},
    {repository_id:'102'},{repository_owner_id:'7'},{jti:''},{exp:t},{exp:t+4000},{iat:t+31},{nbf:t+31}]) {
    await assert.rejects(exchange(inboundRequest(await token({...baseGithub,...changes}))));
  }
  assert.equal(urls.length,0);
  const forged=await token(baseGithub,wrong);
  await assert.rejects(exchange(inboundRequest(forged)));
  const embedded=await token(baseGithub,external,{jku:'https://evil.invalid'});
  await assert.rejects(exchange(inboundRequest(embedded)));
  await assert.rejects(exchange({...inboundRequest(await token(baseGithub)),scope:'repo.write'}),/scope exceeds/);
  assert.equal(calls.length,0);
});

test('GCP VM token with no jti may be reused during bounded TTL, exact sub and audience; delegation denial fails closed',async()=>{
  const {exchange,calls,urls}=build();
  const jwt=await token(baseGoogle);
  for(let i=0;i<2;i++)assert.equal((await exchange(inboundRequest(jwt))).expires_in,120);
  assert.equal(calls.length,2);assert.equal(calls[0].accountId,'acct2');assert.equal(calls[0].subjectId,'i2');
  assert.ok(urls.every(url=>url==='https://www.googleapis.com/oauth2/v3/certs'));
  for (const over of [{email:'user@example.test'},{email_verified:false},{azp:'222'},{iss:'accounts.google.com'}])
    await assert.rejects(exchange(inboundRequest(await token({...baseGoogle,...over}))));
  await assert.rejects(build({mintDelegatedCredential:async()=>{throw Object.assign(new Error('root is revoked'),{status:403})}}).exchange(inboundRequest(jwt)),/not authorized/);
  await assert.rejects(build({fetchJwks:async()=>{throw Error('offline')}}).exchange(inboundRequest(jwt)),/unavailable/);
});

test('ambiguous/unsafe configuration, missing GitHub stable identifiers and first-party JWT audiences are refused',()=>{
  for(const over of [
    {inbound:[githubRule,{...githubRule,accountId:'acctOther'}]},
    {inbound:[{...githubRule,claims:{}}]},
    {inbound:[{...googleRule,issuer:'https://untrusted.example.test'}]},
    {outbound:[{...outboundRule,audience:issuer+'/mcp'}]},
    {outbound:[{...outboundRule,audience:issuer}]},
    {outbound:[outboundRule,{...outboundRule,credentialId:'root2',accountId:'acct2'}]},
  ]) assert.throws(()=>build(over),/workload_/);
});

test('SDK exchanges form to the chosen existing issuer; OpenAI JSON exchange caches and renews before absolute expiry',async()=>{
  const {exchange}=build();
  let clock=t,calls=0,subjectCalls=0;
  const client=createWorkloadIdentityClient({issuer,tokenEndpoint:issuer+'/oauth/mcp/token',now:()=>clock,
    fetchImpl:async(url,init)=>{
      assert.equal(url,issuer+'/oauth/mcp/token');assert.equal(init.redirect,'error');
      return Response.json(await exchange(Object.fromEntries(init.body)));
    }});
  const provider=createOpenAIWorkloadTokenProvider({identityProviderId:'provider_1',serviceAccountId:'sa_1',now:()=>clock,
    getSubjectToken:async()=>{subjectCalls++;return client.issue({serviceCredential:'brk_test',audience:'openai-audience'});},
    fetchImpl:async(url,init)=>{
      calls++;assert.equal(url,'https://auth.openai.com/oauth/token');assert.equal(init.redirect,'error');
      const body=JSON.parse(init.body);
      assert.equal(body.subject_token_type,JWT_TOKEN_TYPE);assert.equal(body.identity_provider_id,'provider_1');assert.equal(body.service_account_id,'sa_1');
      await verifyRsaJwtSignature(readClientAssertion(body.subject_token),agent.publicJwks);
      return Response.json({access_token:'openai_short_lived',issued_token_type:ACCESS_TOKEN_TYPE,token_type:'Bearer',expires_in:80,expires_at:clock+80});
    }});
  const pair=await Promise.all([provider.getToken(),provider.getToken()]);
  assert.equal(pair[0].token,'openai_short_lived');assert.equal(calls,1);assert.equal(subjectCalls,1);
  clock=t+20;await provider.getToken();assert.equal(calls,1);
  clock=t+55;await provider.getToken();assert.equal(calls,2);assert.equal(subjectCalls,2);
  assert.throws(()=>createWorkloadIdentityClient({issuer,tokenEndpoint:'https://wrong.test/token'}));
});
