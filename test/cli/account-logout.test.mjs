import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLogout } from '../../src/commands/account-auth.js';
import { readAccountSession, saveAccountSession } from '../../src/lib/account-session.js';

function fixture(t, session) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-logout-'));
  t.after(() => fs.rmSync(home, {recursive:true,force:true}));
  const options = { home, env: { AGENTSAM_API_KEY:'aak_never_sent', IAM_OAUTH_ISSUER:'https://different-issuer.example' }, write() {} };
  saveAccountSession(session, {home, preserveRefreshToken:false});
  return options;
}
test('CLI revokes native IAM session before deleting local credential', async t => {
  const options = fixture(t, {session_id:'sess_example',host_origin:'https://studio.example'});
  const result = await runLogout(['--json'], {...options, fetchImpl: async (url, init) => {
    assert.equal(String(url),'https://studio.example/api/auth/logout');
    assert.equal(init.headers.authorization,'Bearer sess_example');
    assert.equal(init.redirect,'error');
    assert.ok(readAccountSession(options));
    return Response.json({ok:true});
  }});
  assert.equal(result.server_revocation,'confirmed');
  assert.equal(readAccountSession(options),null);
});
test('CLI revokes OAuth refresh family at stored issuer, not current environment or Studio', async t => {
  const options = fixture(t,{access_token:'iam_at_example',refresh_token:'iam_rt_example',client_id:'iam_cli_agentsam',issuer:'https://issuer.example',host_origin:'https://studio.example'});
  const result = await runLogout(['--json'], {...options, fetchImpl:async (url,init) => {
    assert.equal(String(url),'https://issuer.example/api/oauth/revoke');
    assert.equal(init.redirect,'error');
    assert.deepEqual(Object.fromEntries(init.body),{client_id:'iam_cli_agentsam',token:'iam_rt_example',token_type_hint:'refresh_token'});
    assert.equal(init.headers.authorization,undefined);
    assert.ok(readAccountSession(options));
    return new Response(null,{status:200});
  }});
  assert.equal(result.server_revocation,'confirmed');
  assert.equal(readAccountSession(options),null);
});
test('issuer failure leaves session recoverable; explicit local-only makes lack of revocation visible', async t => {
  const options=fixture(t,{access_token:'iam_at_example',refresh_token:'iam_rt_example',issuer:'https://issuer.example'});
  await assert.rejects(runLogout([], {...options,fetchImpl:async()=>new Response(null,{status:503})}),/revocation_not_confirmed/);
  assert.ok(readAccountSession(options));
  const result=await runLogout(['--local-only'],{...options,fetchImpl:async()=>{throw new Error('must not call remote')}});
  assert.equal(result.server_revocation,'local_only_requested');
  assert.equal(readAccountSession(options),null);
});
test('platform logout without refresh token revokes access family; native failure retains session', async t => {
  const platform=fixture(t,{access_token:'iam_at_example',issuer:'https://issuer.example'});
  await runLogout([], {...platform,fetchImpl:async(_url,init)=>{
    assert.equal(init.body.get('token_type_hint'),'access_token');
    assert.equal(init.body.get('token'),'iam_at_example');
    return new Response(null,{status:200});
  }});
  const native=fixture(t,{session_id:'sess_example',host_origin:'https://studio.example'});
  await assert.rejects(runLogout([],{...native,fetchImpl:async()=>Response.json({ok:false},{status:200})}),/not confirmed/);
  assert.ok(readAccountSession(native));
});
test('concurrent replacement login is never erased',async t=>{
  const options=fixture(t,{session_id:'sess_original',host_origin:'https://studio.example'});
  await assert.rejects(runLogout([],{...options,fetchImpl:async()=>{
    saveAccountSession({session_id:'sess_new',host_origin:'https://studio.example'},{home:options.home});
    return Response.json({ok:true});
  }}),/Session changed/);
  assert.equal(readAccountSession(options).session_id,'sess_new');
});
