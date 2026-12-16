import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { handleWebhookOperations, drainWebhookDeliveries } from './webhook-operations.js';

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

    CREATE TABLE agentsam_webhooks(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,provider TEXT NOT NULL,
      endpoint_url TEXT NOT NULL,events_json TEXT NOT NULL,secret_ref TEXT,
      status TEXT NOT NULL,signature_header TEXT,signature_algorithm TEXT,
      direction TEXT NOT NULL,metadata_json TEXT NOT NULL,
      created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at_unix INTEGER NOT NULL DEFAULT (unixepoch())
    );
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
  assert.equal(created.webhook.direction,undefined);
  assert.equal(created.webhook.secretConfigured,false);

  const list=await handleWebhookOperations(request('/api/operations/webhooks'),env,'acct_1','user_1');
  assert.equal(list.status,200);
  assert.equal((await list.json()).webhooks.length,1);
  const webhookId=created.webhook.id;

  const testResponse=await handleWebhookOperations(request('/api/operations/webhooks/'+webhookId+'/test','POST',{}),env,'acct_1','user_1');
  assert.equal(testResponse.status,200);
  const testResult=await testResponse.json();
  assert.equal(testResult.delivery.status,'queued');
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
  assert.equal((await history.json()).deliveries.length,1);

  const pause=await handleWebhookOperations(request('/api/operations/webhooks/'+webhookId,'PATCH',{status:'disabled'}),env,'acct_1','user_1');
  assert.equal(pause.status,200);
  assert.equal((await pause.json()).webhook.status,'disabled');

  const remove=await handleWebhookOperations(request('/api/operations/webhooks/'+webhookId,'DELETE'),env,'acct_1','user_1');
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
    signingSecret:'a-long-test-secret-value-12345',
    events:['agent.run.completed'],
  }),env,'acct_1','user_1',null,{storeSecret});
  assert.equal(response.status,201);
  const body=await response.json();
  assert.equal(body.webhook.secretConfigured,true);
  assert.equal(body.webhook.secret,undefined);
  const row=await DB.prepare("SELECT secret_ref,metadata_json FROM agentsam_webhooks WHERE id=?").bind(body.webhook.id).first();
  assert.equal(row.secret_ref,'secret_ref_1');
  assert.equal(row.metadata_json.includes('a-long-test-secret-value-12345'),false);
  assert.equal(JSON.parse(storedValue).signing_secret,'a-long-test-secret-value-12345');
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
