import assert from 'node:assert/strict';
import { readFileSync } from "node:fs";
import test from 'node:test';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { handleWebhookOperations, drainWebhookDeliveries, emitOutboundWebhookEvent, handleInboundWebhook } from './webhook-operations.js';
import { consumeProviderWebhookEvent } from './provider-webhook-consumers.js';

function d1Database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  sqlite.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT);
    INSERT INTO accounts VALUES ('acct_1','active');
    CREATE TABLE account_memberships(
      account_id TEXT,user_id TEXT,status TEXT,role TEXT,
      PRIMARY KEY(account_id,user_id)
    );
    INSERT INTO account_memberships VALUES ('acct_1','user_1','active','owner');
    CREATE TABLE user_secrets(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,is_active INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE agentsam_webhooks(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,provider TEXT NOT NULL,
      endpoint_url TEXT NOT NULL,events_json TEXT NOT NULL,secret_ref TEXT,
      status TEXT NOT NULL,signature_header TEXT,signature_algorithm TEXT,
      direction TEXT NOT NULL,metadata_json TEXT NOT NULL,
      last_verified_at_unix INTEGER,last_event_at_unix INTEGER,last_error_code TEXT,last_error_message TEXT,
      created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at_unix INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE agentsam_webhook_events(id TEXT PRIMARY KEY);
    CREATE TABLE agentsam_service_registry(service_name TEXT PRIMARY KEY,label TEXT,kind TEXT,metadata_json TEXT,updated_at INTEGER);
    CREATE TABLE agentsam_webhook_deliveries(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,webhook_id TEXT NOT NULL,
      event_id TEXT,event_type TEXT NOT NULL,idempotency_key TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',payload_storage_key TEXT,
      status TEXT NOT NULL,attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,next_attempt_at_unix INTEGER NOT NULL,
      last_attempt_at_unix INTEGER,response_status INTEGER,last_error_code TEXT,
      last_error_message TEXT,created_at_unix INTEGER NOT NULL,
      updated_at_unix INTEGER NOT NULL,completed_at_unix INTEGER,payload_expires_at_unix INTEGER
    );
    CREATE UNIQUE INDEX idx_test_webhook_delivery_idempotency
      ON agentsam_webhook_deliveries(account_id,idempotency_key);
    CREATE TABLE agentsam_webhook_delivery_attempts(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,delivery_id TEXT NOT NULL,
      attempt_number INTEGER NOT NULL,status TEXT NOT NULL,request_id TEXT,
      response_status INTEGER,response_headers_json TEXT NOT NULL DEFAULT '{}',
      response_preview TEXT,error_code TEXT,error_message TEXT,
      started_at_unix INTEGER NOT NULL,completed_at_unix INTEGER,
      UNIQUE(delivery_id,attempt_number)
    );

    CREATE TABLE agentsam_queue_job(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,physical_queue TEXT NOT NULL,
      logical_queue TEXT NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,available_at INTEGER NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,max_attempts INTEGER NOT NULL DEFAULT 3,
      idempotency_key TEXT NOT NULL,source_run_id TEXT,step_id TEXT,
      lease_owner TEXT,lease_expires_at INTEGER,lease_generation INTEGER NOT NULL DEFAULT 0,
      job_json TEXT NOT NULL,created_at_unix INTEGER NOT NULL,updated_at_unix INTEGER NOT NULL,
      completed_at_unix INTEGER,result_json TEXT,error_json TEXT
    );
    CREATE UNIQUE INDEX idx_test_queue_idempotency
      ON agentsam_queue_job(account_id,idempotency_key);
  `);
  sqlite.exec(readFileSync(new URL("../migrations/1480_webhook_event_canonical.sql",import.meta.url),"utf8"));
  return {
    exec: sql => sqlite.exec(sql),
    prepare(sql) {
      return {
        bind(...args) {
          const statement = sqlite.prepare(sql);
          return {
            async first() { return statement.get(...args) || null; },
            async all() { return { results: statement.all(...args) }; },
            async run() { const result=statement.run(...args); return { meta:{changes:result.changes},changes:result.changes }; },
          };
        },
      };
    },
    close: () => sqlite.close(),
  };
}

function request(path,method='GET',body=null) {
  const headers = new Headers({
    origin:'https://studio.example.net',
    'sec-fetch-site':'same-origin',
  });
  if (body !== null) headers.set('content-type','application/json');
  return new Request('https://studio.example.net'+path,{
    method,headers,body:body===null?undefined:JSON.stringify(body),
  });
}

test('outbound webhook operations persist, enqueue, deliver, inspect, pause and retire account-owned destinations', async (t) => {
  const DB=d1Database();
  t.after(()=>DB.close());
  const env={DB,AGENTSAM_ENVIRONMENT:'local'};
  const create=await handleWebhookOperations(request('/api/operations/webhooks','POST',{
    name:'Order alerts',
    url:'https://receiver.customer.net/agentsam/events',
    auth:'none',
    events:['workflow.completed'],
  }),env,'acct_1','user_1');
  assert.equal(create.status,201);
  const created=await create.json();
  assert.equal(created.webhook.name,'Order alerts');
  assert.equal(created.webhook.direction,"outbound");
  assert.equal(created.webhook.secretConfigured,false);

  const list=await handleWebhookOperations(request('/api/operations/webhooks'),env,'acct_1','user_1');
  assert.equal(list.status,200);
  assert.equal((await list.json()).webhooks.length,1);
  const webhookId=created.webhook.id;

  const testResponse=await handleWebhookOperations(request('/api/operations/webhooks/'+webhookId+'/test','POST',{}),env,'acct_1','user_1');
  assert.equal(testResponse.status,200);
  const testResult=await testResponse.json();
  assert.equal(testResult.delivery.status,'queued');
  const queuedHistory=await handleWebhookOperations(request('/api/operations/webhooks/'+webhookId+'/deliveries'),env,'acct_1','user_1');
  const [queuedRow]=(await queuedHistory.json()).deliveries;
  assert.equal(queuedRow.id,testResult.delivery.id);
  assert.equal(queuedRow.status,'queued');
  assert.equal(queuedRow.attempt_id,null);
  assert.equal(queuedRow.delivery_completed_at_unix,null);
  assert.ok(queuedRow.next_attempt_at_unix);
  const queuedJob=await DB.prepare("SELECT logical_queue,kind FROM agentsam_queue_job WHERE account_id='acct_1'").bind().first();
  assert.equal(queuedJob.logical_queue,'webhooks');
  assert.equal(queuedJob.kind,'webhook.delivery');

  const delivered=await drainWebhookDeliveries(env,{
    fetchImpl:async (url,init)=>{
      assert.equal(url,'https://receiver.customer.net/agentsam/events');
      assert.equal(init.method,'POST');
      assert.equal(init.headers.get('x-agentsam-event'),'webhook.test');
      return new Response('accepted',{status:202,headers:{'content-type':'text/plain','x-request-id':'req_123'}});
    },
  });
  assert.deepEqual(delivered,{ok:true,claimed:1,completed:1,failed:0,retried:0});
  const delivery=await DB.prepare("SELECT status,response_status,attempt_count FROM agentsam_webhook_deliveries WHERE id=?").bind(testResult.delivery.id).first();
  assert.deepEqual([delivery.status,delivery.response_status,delivery.attempt_count],['delivered',202,1]);
  const attempt=await DB.prepare("SELECT status,response_status,response_preview FROM agentsam_webhook_delivery_attempts WHERE delivery_id=?").bind(testResult.delivery.id).first();
  assert.deepEqual([attempt.status,attempt.response_status,attempt.response_preview],['succeeded',202,'accepted']);

  const history=await handleWebhookOperations(request('/api/operations/webhooks/'+webhookId+'/deliveries'),env,'acct_1','user_1');
  assert.equal(history.status,200);
  const deliveredRows=(await history.json()).deliveries;
  assert.equal(deliveredRows.length,1);
  assert.equal(deliveredRows[0].id,testResult.delivery.id);
  assert.equal(deliveredRows[0].status,'delivered');
  assert.equal(deliveredRows[0].attempt_status,'succeeded');
  assert.equal(deliveredRows[0].attempt_response_status,202);
  assert.ok(deliveredRows[0].delivery_completed_at_unix);

  const pause=await handleWebhookOperations(request('/api/operations/webhooks/'+webhookId,'PATCH',{status:'disabled'}),env,'acct_1','user_1');
  assert.equal(pause.status,200);
  assert.equal((await pause.json()).webhook.status,'disabled');

  const remove=await handleWebhookOperations(request('/api/operations/webhooks/'+webhookId,'DELETE',{}),env,'acct_1','user_1');
  assert.equal(remove.status,200);
  assert.equal((await remove.json()).status,'retired');
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM agentsam_webhook_deliveries WHERE webhook_id=?").bind(webhookId).first()).n,1);
});

test('HMAC credentials are stored by reference and never returned in webhook metadata', async (t) => {
  const DB=d1Database();
  t.after(()=>DB.close());
  const env={DB,AGENTSAM_ENVIRONMENT:'local'};
  let storedValue=null;
  const storeSecret=async (_env,_accountId,input)=>{
    storedValue=input.value;
    return {credentialId:'secret_ref_1'};
  };
  const response=await handleWebhookOperations(request('/api/operations/webhooks','POST',{
    name:'Signed alerts',
    url:'https://receiver.customer.net/hooks',
    auth:'hmac',
    signingSecret:['a','long','test','secret','value','12345'].join('-'),
    events:['workflow.completed'],
  }),env,'acct_1','user_1',null,{storeSecret});
  assert.equal(response.status,201);
  const body=await response.json();
  assert.equal(body.webhook.secretConfigured,true);
  assert.equal(body.webhook.secret,undefined);
  const row=await DB.prepare("SELECT secret_ref,metadata_json FROM agentsam_webhooks WHERE id=?").bind(body.webhook.id).first();
  assert.equal(row.secret_ref,'secret_ref_1');
  assert.equal(row.metadata_json.includes(['a','long','test','secret','value','12345'].join('-')),false);
  assert.equal(JSON.parse(storedValue).signing_secret,['a','long','test','secret','value','12345'].join('-'));
});

test('account membership and public HTTPS destination checks protect webhook mutations', async (t) => {
  const DB=d1Database();
  t.after(()=>DB.close());
  const env={DB};
  const denied=await handleWebhookOperations(request('/api/operations/webhooks','POST',{
    name:'Bad owner',url:'https://receiver.customer.net/hooks',auth:'none',events:['workflow.completed'],
  }),env,'acct_1','not_a_member');
  assert.equal(denied.status,403);

  const localUrl=await handleWebhookOperations(request('/api/operations/webhooks','POST',{
    name:'Local target',url:'http://127.0.0.1:8080/hook',auth:'none',events:['workflow.completed'],
  }),env,'acct_1','user_1');
  assert.equal(localUrl.status,400);
  assert.equal((await localUrl.json()).error,'destination_https_required');
});


test('webhook event choices come from the canonical producer catalog and reject unsupported events', async (t) => {
  const DB=d1Database();
  t.after(()=>DB.close());
  const env={DB,AGENTSAM_ENVIRONMENT:'local'};
  const catalog=await handleWebhookOperations(request('/api/operations/webhooks/events'),env,'acct_1','user_1');
  assert.equal(catalog.status,200);
  assert.deepEqual((await catalog.json()).events.map(event=>event.value),[
    'workflow.completed','workflow.failed','email.sent','email.received',
    'email.delivered','email.delivery_delayed','email.bounced','email.complained',
    'email.failed','email.opened','email.clicked',
  ]);
  const unsupported=await handleWebhookOperations(request('/api/operations/webhooks','POST',{
    name:'Unsupported event',url:'https://receiver.customer.net/hooks',auth:'none',events:['agent.run.completed'],
  }),env,'acct_1','user_1');
  assert.equal(unsupported.status,400);
  assert.equal((await unsupported.json()).error,'webhook_event_not_supported');
});

test('workflow webhook dispatch is account-scoped and idempotent', async (t) => {
  const DB=d1Database();
  t.after(()=>DB.close());
  const env={DB,AGENTSAM_ENVIRONMENT:'local'};
  const created=await handleWebhookOperations(request('/api/operations/webhooks','POST',{
    name:'Workflow alerts',url:'https://receiver.customer.net/workflows',auth:'none',events:['workflow.completed'],
  }),env,'acct_1','user_1');
  assert.equal(created.status,201);
  await DB.prepare("INSERT INTO accounts(id,status) VALUES ('acct_2','active')").bind().run();
  await DB.prepare(`INSERT INTO agentsam_webhooks(
    id,account_id,provider,endpoint_url,events_json,status,signature_header,signature_algorithm,direction,metadata_json
  ) VALUES ('awh_other','acct_2','custom','https://other.customer.net/hook','[\"workflow.completed\"]','active','X-AgentSam-Signature','sha256','outbound','{}')`).bind().run();

  const first=await emitOutboundWebhookEvent(env,{
    accountId:'acct_1',eventType:'workflow.completed',eventId:'evt_workflow_1',payload:{runId:'run_1'},
  });
  const second=await emitOutboundWebhookEvent(env,{
    accountId:'acct_1',eventType:'workflow.completed',eventId:'evt_workflow_1',payload:{runId:'run_1'},
  });
  assert.equal(first.queued,1);
  assert.equal(second.queued,1);
  assert.equal(second.deliveries[0].status,'existing');
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM agentsam_webhook_deliveries WHERE account_id='acct_1'").bind().first()).n,1);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM agentsam_webhook_deliveries WHERE account_id='acct_2'").bind().first()).n,0);
});

test('retry exhaustion marks the delivery failed instead of leaving it queued', async (t) => {
  const DB=d1Database();
  t.after(()=>DB.close());
  const env={DB,AGENTSAM_ENVIRONMENT:'local'};
  const created=await handleWebhookOperations(request('/api/operations/webhooks','POST',{
    name:'Failing endpoint',url:'https://receiver.customer.net/fail',auth:'none',events:['workflow.failed'],
  }),env,'acct_1','user_1');
  const webhook=(await created.json()).webhook;
  const testResponse=await handleWebhookOperations(request(`/api/operations/webhooks/${webhook.id}/test`,'POST',{}),env,'acct_1','user_1');
  const testResult=await testResponse.json();
  await DB.prepare("UPDATE agentsam_webhook_deliveries SET max_attempts=1 WHERE id=?").bind(testResult.delivery.id).run();
  const drained=await drainWebhookDeliveries(env,{
    fetchImpl:async()=>new Response('temporary failure',{status:503}),
  });
  assert.deepEqual(drained,{ok:true,claimed:1,completed:0,failed:1,retried:0});
  const delivery=await DB.prepare("SELECT status,attempt_count,last_error_code,completed_at_unix FROM agentsam_webhook_deliveries WHERE id=?").bind(testResult.delivery.id).first();
  assert.equal(delivery.status,'failed');
  assert.equal(delivery.attempt_count,1);
  assert.equal(delivery.last_error_code,'http_503');
  assert.ok(delivery.completed_at_unix);
});

test('HMAC secret rotation preserves configured headers and deactivates the previous Vault credential', async (t) => {
  const DB=d1Database();
  t.after(()=>DB.close());
  const env={DB,AGENTSAM_ENVIRONMENT:'local'};
  await DB.prepare("INSERT INTO user_secrets(id,account_id,is_active) VALUES ('secret_ref_1','acct_1',1)").bind().run();
  const storedBundles=[];
  const storeSecret=async (_env,_accountId,input)=>{
    storedBundles.push(JSON.parse(input.value));
    return {credentialId:storedBundles.length===1?'secret_ref_1':'secret_ref_2'};
  };
  const created=await handleWebhookOperations(request('/api/operations/webhooks','POST',{
    name:'Signed workflow alerts',url:'https://receiver.customer.net/signed',auth:'hmac',
    signingSecret:['old','signing','secret','long','enough','123'].join('-'),headers:[{name:'X-Workspace',value:'operations'}],
    events:['workflow.completed'],
  }),env,'acct_1','user_1',null,{storeSecret});
  assert.equal(created.status,201);
  const webhook=(await created.json()).webhook;
  const rotated=await handleWebhookOperations(request(`/api/operations/webhooks/${webhook.id}/rotate-secret`,'POST',{}),env,'acct_1','user_1',null,{
    storeSecret,
    resolveSecret:async()=>({value:JSON.stringify(storedBundles[0])}),
  });
  assert.equal(rotated.status,200);
  const body=await rotated.json();
  assert.match(body.secret,/^whsec_[a-f0-9]{64}$/);
  assert.equal(body.webhook.secretConfigured,true);
  assert.equal(storedBundles[1].headers['X-Workspace'],'operations');
  assert.equal(storedBundles[1].signing_secret,body.secret);
  assert.equal((await DB.prepare("SELECT secret_ref FROM agentsam_webhooks WHERE id=?").bind(webhook.id).first()).secret_ref,'secret_ref_2');
  assert.equal((await DB.prepare("SELECT is_active FROM user_secrets WHERE id='secret_ref_1'").bind().first()).is_active,0);
});

test("generic inbound static-header webhook mints opaque URL, verifies, deduplicates and records bad auth without secrets",async t=>{
 const DB=d1Database();t.after(()=>DB.close()); const env={DB};
 let bundle;
 const storeSecret=async(_e,_a,input)=>{bundle=input.value;return {credentialId:"ref_in"}};
 const resolveSecret=async()=>({value:bundle});
 const create=await handleWebhookOperations(request("/api/operations/webhooks","POST",{name:"Cloudflare",direction:"inbound",provider:"cloudflare",auth:"headers"}),env,"acct_1","user_1",null,{storeSecret});
 assert.equal(create.status,201);const {webhook,secret}=await create.json();
 assert.match(webhook.url,/api\/webhooks\/inbound\/awh_in_[a-z0-9]+$/);
 assert.equal(webhook.status,"pending");
 const deliver=token=>handleInboundWebhook(new Request(webhook.url,{method:"POST",headers:{"cf-webhook-auth":token},body:JSON.stringify({id:"provider-event",type:"test"})}),env,{resolveSecret});
 assert.equal((await deliver("wrong")).status,401);
 const first=await (await deliver(secret)).json(); assert.equal(first.verified,true);assert.equal(first.duplicate,false);
 assert.equal((await (await deliver(secret)).json()).duplicate,true);
 const rows=(await DB.prepare("SELECT signature_valid,status,payload_json,headers_json FROM agentsam_webhook_events ORDER BY signature_valid").bind().all()).results;
 assert.deepEqual(rows.map(r=>[r.signature_valid,r.status]),[[0,"failed"],[1,"processed"]]);
 assert.equal(rows[0].payload_json,null);assert.equal(rows[0].headers_json,null);
 const row=await DB.prepare("SELECT status,last_verified_at_unix FROM agentsam_webhooks WHERE id=?").bind(webhook.id).first();
 assert.equal(row.status,"active");assert.ok(row.last_verified_at_unix);
});

test("secret URL is never returned or persisted in plaintext and resolves only for actual delivery",async t=>{
 const DB=d1Database();t.after(()=>DB.close());const env={DB,AGENTSAM_ENVIRONMENT:"local"};let bundle;
 const storeSecret=async(_e,_a,input)=>{bundle=input.value;return {credentialId:"ref_url"}};
 const resolveSecret=async()=>({value:bundle});
 const url="https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/test-secret-url";
 const created=await handleWebhookOperations(request("/api/operations/webhooks","POST",{name:"build",url,auth:"none"}),env,"acct_1","user_1",null,{storeSecret});
 assert.equal(created.status,201);const {webhook}=await created.json();assert.equal(webhook.url,"https://api.cloudflare.com");
 const queued=await handleWebhookOperations(request("/api/operations/webhooks/"+webhook.id+"/test","POST",{}),env,"acct_1","user_1");assert.equal(queued.status,200);
 const summary=await drainWebhookDeliveries(env,{resolveSecret,fetchImpl:async(target)=>{assert.equal(target,url);return new Response(url,{status:200})}});
 assert.equal(summary.completed,1);
 const attempt=await DB.prepare("SELECT response_preview FROM agentsam_webhook_delivery_attempts").bind().first();assert.equal(attempt.response_preview,"");
});

test('history differentiates scheduled retry from failed attempt and remains account scoped', async (t) => {
  const DB=d1Database();
  t.after(()=>DB.close());
  const env={DB,AGENTSAM_ENVIRONMENT:'local'};
  const create=await handleWebhookOperations(request('/api/operations/webhooks','POST',{
    name:'Temporary downstream failure',url:'https://receiver.customer.net/retry',auth:'none',events:['workflow.failed'],
  }),env,'acct_1','user_1');
  const webhook=(await create.json()).webhook;
  const testResponse=await handleWebhookOperations(request('/api/operations/webhooks/'+webhook.id+'/test','POST',{}),env,'acct_1','user_1');
  const receipt=(await testResponse.json()).delivery;
  const now=Math.floor(Date.now()/1000);
  const drained=await drainWebhookDeliveries(env,{
    fetchImpl:async()=>new Response('try later',{status:503}),
    now:()=>now,
  });
  assert.equal(drained.retried,1);
  const path='/api/operations/webhooks/'+webhook.id+'/deliveries';
  const history=await handleWebhookOperations(request(path),env,'acct_1','user_1');
  const [row]=(await history.json()).deliveries;
  assert.equal(row.id,receipt.id);
  assert.equal(row.status,'queued');
  assert.equal(row.attempt_status,'failed');
  assert.equal(row.attempt_response_status,503);
  assert.equal(row.delivery_completed_at_unix,null);
  assert.ok(row.next_attempt_at_unix>now);

  await DB.prepare("INSERT INTO accounts VALUES ('acct_2','active')").bind().run();
  await DB.prepare("INSERT INTO account_memberships VALUES ('acct_2','user_2','active','owner')").bind().run();
  const denied=await handleWebhookOperations(request(path),env,'acct_2','user_2');
  assert.equal(denied.status,404);
  const deniedMembership=await handleWebhookOperations(request(path),env,'acct_1','user_2');
  assert.equal(deniedMembership.status,403);
});

test("OpenAI receivers provision before secret issuance and isolate Vault keys per endpoint and account", async t => {
  const DB=d1Database(); t.after(()=>DB.close()); const env={DB};
  DB.exec("INSERT INTO accounts VALUES ('acct_2','active'); INSERT INTO account_memberships VALUES ('acct_2','user_2','active','owner')");
  const vault=new Map(); let seq=0;
  const storeSecret=async(_e,account,input)=>{ const id="ref_"+(++seq); vault.set(id,{account,value:input.value}); await DB.prepare("INSERT INTO user_secrets(id,account_id) VALUES (?,?)").bind(id,account).run(); return {credentialId:id}; };
  const resolveSecret=async(_e,account,{credentialId})=>{const row=vault.get(credentialId); const active=await DB.prepare("SELECT is_active FROM user_secrets WHERE id=? AND account_id=?").bind(credentialId,account).first(); if(row?.account!==account||!active?.is_active)throw Error("secret_not_found");return {value:row.value};};
  const key1=Buffer.alloc(32,7),key2=Buffer.alloc(32,8),key3=Buffer.alloc(32,9);
  const secret=key=>"whsec_"+key.toString("base64");
  const create=async(account,user,name)=>{const response=await handleWebhookOperations(request("/api/operations/webhooks","POST",{name,direction:"inbound",provider:"openai",auth:"hmac",events:["safety.warning_issued","safety.deactivation_issued"]}),env,account,user,null,{storeSecret});assert.equal(response.status,201);const body=await response.json();assert.equal(body.secret,undefined);assert.equal(body.webhook.secretConfigured,false);return body.webhook};
  const a=await create("acct_1","user_1","Org safety"), b=await create("acct_1","user_1","Project safety"), c=await create("acct_2","user_2","Customer safety");
  assert.notEqual(a.url,b.url);assert.notEqual(b.url,c.url);
  const save=(webhook,key,account="acct_1",user="user_1")=>handleWebhookOperations(request("/api/operations/webhooks/"+webhook.id,"PATCH",{signingSecret:secret(key)}),env,account,user,null,{storeSecret});
  const deliver=async(webhook,key,{eventType="safety.warning_issued",id="msg_same",stale=false}={})=>{
    const timestamp=String(Math.floor(Date.now()/1000)-(stale?301:0));const body=JSON.stringify({id:"evt_same",type:eventType,created_at:Number(timestamp),data:{id:"obj"}});
    const signature=createHmac("sha256",key).update(id+"."+timestamp+"."+body).digest("base64");
    return handleInboundWebhook(new Request(webhook.url,{method:"POST",headers:{"webhook-id":id,"webhook-timestamp":timestamp,"webhook-signature":"v1,"+signature},body}),env,{resolveSecret});
  };
  assert.equal((await deliver(a,key1)).status,503);
  assert.equal((await save(a,key1,"acct_2","user_2")).status,404);
  for(const [w,k,account,user] of [[a,key1,"acct_1","user_1"],[b,key2,"acct_1","user_1"],[c,key3,"acct_2","user_2"]]) {const r=await save(w,k,account,user);assert.equal(r.status,200);const v=await r.json();assert.equal(v.webhook.secretConfigured,true);assert.equal(JSON.stringify(v).includes(secret(k)),false);}
  assert.equal((await deliver(a,key2)).status,401);
  assert.equal((await deliver(a,key1,{stale:true})).status,401);
  const initial=await deliver(a,key1);assert.equal(initial.status,200);assert.equal((await initial.json()).duplicate,false);
  assert.equal((await (await deliver(a,key1)).json()).duplicate,true);
  assert.equal((await (await deliver(b,key2)).json()).duplicate,false);
  assert.equal((await (await deliver(c,key3)).json()).duplicate,false);
  assert.equal((await (await deliver(a,key1,{id:"msg_filter",eventType:"response.completed"})).json()).status,"ignored");
  assert.equal((await save(a,key3)).status,200);
  assert.equal((await deliver(a,key1,{id:"msg_rotated"})).status,401);
  assert.equal((await deliver(a,key3,{id:"msg_rotated"})).status,200);
  const rows=(await DB.prepare("SELECT account_id,webhook_id,status FROM agentsam_webhook_events WHERE signature_valid=1").bind().all()).results;
  assert.equal(rows.length,5);assert.equal(rows.filter(x=>x.account_id==="acct_2").length,1);
  const list=await (await handleWebhookOperations(request("/api/operations/webhooks"),env,"acct_1","user_1")).json();
  assert.equal(list.webhooks.length,2);assert.equal(JSON.stringify(list).includes(secret(key3)),false);
  assert.equal((await handleWebhookOperations(request("/api/operations/webhooks/"+a.id+"/rotate-secret","POST",{}),env,"acct_1","user_1")).status,409);
  await handleWebhookOperations(request("/api/operations/webhooks/"+a.id,"PATCH",{status:"disabled"}),env,"acct_1","user_1");
  assert.equal((await deliver(a,key3,{id:"disabled"})).status,404);
});

test("Stripe receivers take the secret after the URL, verify Stripe signatures, drop customer details and retry a failed dispatch", async t => {
  const DB=d1Database(); t.after(()=>DB.close()); const env={DB};
  let bundle;
  const storeSecret=async(_e,_a,input)=>{bundle=input.value;return {credentialId:"ref_stripe"}};
  const resolveSecret=async()=>({value:bundle});
  const created=await handleWebhookOperations(request("/api/operations/webhooks","POST",{name:"Store payments",direction:"inbound",provider:"stripe",auth:"hmac"}),env,"acct_1","user_1",null,{storeSecret});
  assert.equal(created.status,201);
  const {webhook,secret:minted}=await created.json();
  assert.equal(minted,undefined);
  assert.equal(webhook.signatureAlgorithm,"stripe");
  const secret="whsec_"+"fixtureOnly".repeat(3);
  const save=value=>handleWebhookOperations(request("/api/operations/webhooks/"+webhook.id,"PATCH",{signingSecret:value}),env,"acct_1","user_1",null,{storeSecret});
  const body=JSON.stringify({id:"evt_1",object:"event",type:"checkout.session.completed",livemode:false,data:{object:{id:"cs_1",object:"checkout.session",
    amount_total:2000,currency:"usd",customer:"cus_1",payment_status:"paid",customer_details:{email:"buyer@example.com",name:"Sample Buyer"}}}});
  const deliver=(key=secret)=>{
    const t=Math.floor(Date.now()/1000), hmac=createHmac("sha256",key).update(t+"."+body).digest("hex");
    // Test-mode deliveries carry a second, v0 signature.
    return handleInboundWebhook(new Request(webhook.url,{method:"POST",headers:{"stripe-signature":`t=${t},v1=${hmac},v0=${"0".repeat(64)}`},body}),env,{resolveSecret});
  };
  assert.equal((await deliver()).status,503);
  assert.equal((await save("not-a-stripe-secret")).status,400);
  assert.equal((await save(secret)).status,200);
  assert.equal((await deliver("whsec_"+"x".repeat(32))).status,401);

  // No hook tables yet: the dispatch fails, so Stripe is asked to send it again.
  assert.equal((await deliver()).status,503);
  DB.exec("CREATE TABLE agentsam_hook(id TEXT,account_id TEXT,user_id TEXT,scope_type TEXT,scope_ref TEXT,provider TEXT,trigger TEXT,event_type TEXT,hook_key TEXT,handler_type TEXT,handler_config_json TEXT,metadata_json TEXT,match_json TEXT,failure_mode TEXT,timeout_ms INTEGER,priority INTEGER,workflow_id TEXT,description TEXT,is_active INTEGER)");
  const retried=await deliver();
  assert.equal(retried.status,200);
  assert.equal((await retried.json()).status,"processed");

  const stored=await DB.prepare("SELECT payload_json,metadata_json,attempt_count FROM agentsam_webhook_events WHERE signature_valid=1").bind().first();
  assert.equal(stored.attempt_count,2);
  assert.doesNotMatch(stored.payload_json+stored.metadata_json,/buyer@example\.com|Sample Buyer/);
  assert.deepEqual(JSON.parse(stored.payload_json).details,{objectId:"cs_1",objectType:"checkout.session",amount:2000,currency:"usd",customerId:"cus_1",status:"paid",livemode:false});
  assert.equal((await handleWebhookOperations(request("/api/operations/webhooks/"+webhook.id+"/rotate-secret","POST",{}),env,"acct_1","user_1")).status,409);
});

test("a Stripe event whose workflow does not start is reported as failed and claimed afresh on redelivery", async () => {
  const claims=new Set();
  const hook={id:"hook_1",account_id:"acct_1",user_id:"user_1",scope_type:"account",scope_ref:"acct_1",provider:"account",trigger:"Notification",
    event_type:"stripe.checkout.session.completed",hook_key:"fulfil",handler_type:"workflow",workflow_id:"wf_1",handler_config_json:"{}",metadata_json:"{}",
    match_json:"{}",failure_mode:"open",timeout_ms:15000,priority:10,is_active:1};
  const DB={prepare:sql=>({bind:(...args)=>({
    all:async()=>({results:[hook]}),
    first:async()=>null, // the hook owner cannot be resolved, so the workflow never starts
    run:async()=>{if(sql.includes("INSERT INTO agentsam_hook_invocation_claims"))claims.add(args[2]);return {meta:{changes:1}};},
  })})};
  const consume=attempt=>consumeProviderWebhookEvent({DB},{accountId:"acct_1",provider:"stripe",eventType:"checkout.session.completed",
    deliveryId:"awh_in_1:evt_1",payload:{details:{objectId:"cs_1",amount:2000}},attempt});
  assert.equal((await consume(1)).status,"failed");
  assert.equal((await consume(2)).status,"failed");
  assert.deepEqual([...claims],["stripe:awh_in_1:evt_1","stripe:awh_in_1:evt_1:attempt2"]);
});

test("Stripe agent checkout hooks answer from the receiving account's catalog, only when listed", async t => {
  const DB=d1Database(); t.after(()=>DB.close()); const env={DB};
  const secret="whsec_"+"fixtureOnly".repeat(3);
  let bundle;
  const storeSecret=async(_e,_a,input)=>{bundle=input.value;return {credentialId:"ref_stripe"}};
  const resolveSecret=async()=>({value:bundle});
  DB.exec(`CREATE TABLE cms_sites(id TEXT PRIMARY KEY,account_id TEXT,settings_json TEXT);
    CREATE TABLE products(id INTEGER PRIMARY KEY,site_id TEXT,price_cents INTEGER,status TEXT);
    CREATE TABLE product_variants(id INTEGER PRIMARY KEY,product_id INTEGER,sku TEXT,price_cents INTEGER,inventory_qty INTEGER);
    INSERT INTO cms_sites VALUES('site_1','acct_1','{}'),('site_2','acct_2','{}');
    INSERT INTO products VALUES(1,'site_1',2500,'active'),(2,'site_2',900,'active');
    INSERT INTO product_variants VALUES(1,1,'TEE-M',NULL,3),(2,2,'OTHER',NULL,9);`);
  const create=async events=>(await (await handleWebhookOperations(request("/api/operations/webhooks","POST",{name:"Agent checkout",direction:"inbound",provider:"stripe",auth:"hmac",signingSecret:secret,events}),env,"acct_1","user_1",null,{storeSecret})).json()).webhook;
  const listed=await create(["delegated_commerce.product_price_availability","v1.delegated_checkout.finalize_checkout"]);
  const deliver=(webhook,payload)=>{
    const body=JSON.stringify(payload), t=Math.floor(Date.now()/1000), hmac=createHmac("sha256",secret).update(t+"."+body).digest("hex");
    return handleInboundWebhook(new Request(webhook.url,{method:"POST",headers:{"stripe-signature":`t=${t},v1=${hmac}`},body}),env,{resolveSecret});
  };
  const price=sku=>({id:"req_"+sku,type:"delegated_commerce.product_price_availability",context:"acct_merchant",data:{sku_id:sku}});
  const own=await (await deliver(listed,price("TEE-M"))).json();
  assert.deepEqual([own.sku_id,own.merchant_id,own.availability,own.price],["TEE-M","acct_merchant",{status:"in_stock",quantity:3},{unit_amount:2500,currency:"usd"}]);
  // Another account's SKU is not sold here.
  assert.equal((await (await deliver(listed,price("OTHER"))).json()).deleted,true);

  const order=(id,lines)=>({id,type:"v1.delegated_checkout.finalize_checkout",data:{email:"buyer@example.com",line_item_details:lines}});
  const decide=async payload=>(await (await deliver(listed,payload)).json()).manual_approval_details.type;
  assert.equal(await decide(order("req_ok",[{sku_id:"TEE-M",quantity:3}])),"approved");
  assert.equal(await decide(order("req_split",[{sku_id:"TEE-M",quantity:2},{sku_id:"TEE-M",quantity:2}])),"declined");
  assert.equal(await decide(order("req_foreign",[{sku_id:"OTHER",quantity:1}])),"declined");
  const stored=(await DB.prepare("SELECT payload_json FROM agentsam_webhook_events").bind().all()).results;
  assert.doesNotMatch(JSON.stringify(stored),/buyer@example\.com/);

  const unlisted=await create([]);
  assert.equal((await deliver(unlisted,price("TEE-M"))).status,409);
});
