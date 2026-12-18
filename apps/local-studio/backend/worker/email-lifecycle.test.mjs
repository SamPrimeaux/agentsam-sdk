import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyCloudflareEmailEvent, consumeCloudflareEmailEvents } from "./email-lifecycle.js";
import { normalizeCloudflareEmailEvent, projectEmailLifecycle } from "../../../../packages/agentsam-communications/src/index.js";
function event(kind="delivered",eventId="1",recipient="a@example.net",timestamp="2026-12-18T00:05:00Z") {
  return {type:"cf.email.sending.message."+kind,source:{type:"email.sending",zoneId:"zone",domain:"example.com"},
    payload:{eventId,messageId:"msg-1",sender:"agent@example.com",recipient,terminal:kind!=="deferred",delivery:{status:kind}},
    metadata:{accountId:"cf-acct",eventSubscriptionId:"sub",eventSchemaVersion:1,eventTimestamp:timestamp}};
}
function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    CREATE TABLE email_logs(id TEXT PRIMARY KEY,account_id TEXT, direction TEXT, provider TEXT, connection_id TEXT,email_address_id TEXT,external_message_id TEXT, from_email TEXT,to_email TEXT,status TEXT, metadata TEXT,updated_at TEXT);
    CREATE TABLE email_addresses(id TEXT PRIMARY KEY,account_id TEXT,domain_id TEXT,email_domain_provider_id TEXT,address TEXT,domain TEXT);
    CREATE TABLE domains(id TEXT PRIMARY KEY,zone_id TEXT);
    CREATE TABLE email_domain_providers(id TEXT PRIMARY KEY,account_id TEXT,domain_id TEXT,provider TEXT);
    CREATE TABLE email_events(id TEXT PRIMARY KEY,account_id TEXT,email_id TEXT,provider TEXT,external_event_id TEXT,event_type TEXT,recipient TEXT,occurred_at TEXT,metadata_json TEXT);
    INSERT INTO domains VALUES('d','zone');
    INSERT INTO email_domain_providers VALUES('p','acct','d','cloudflare');
    INSERT INTO email_addresses VALUES('a','acct','d','p','agent@example.com','example.com');
    INSERT INTO email_logs VALUES('e','acct','outbound','cloudflare','p','a','msg-1','agent@example.com','a@example.net,b@example.net','accepted','{"to":["a@example.net","b@example.net"]}',NULL);
  `);
  const DB = {prepare(query) { return {bind(...args) { const stmt=sql.prepare(query); return {
    first:async()=>stmt.get(...args), all:async()=>({results:stmt.all(...args)}),
    run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}})
  }; }}; }};
  return {sql,env:{DB,CLOUDFLARE_ACCOUNT_ID:"cf-acct"}};
}
test("provider shape, invalid origin, version and contradictory status",()=>{
  assert.equal(normalizeCloudflareEmailEvent(event("deferred")).eventType,"delayed");
  assert.throws(()=>normalizeCloudflareEmailEvent({...event(),type:"cf.email.routing.message.delivered"}),/invalid_email_lifecycle_event/);
  assert.throws(()=>normalizeCloudflareEmailEvent({...event(),metadata:{...event().metadata,eventSchemaVersion:2}}),/invalid_email_lifecycle_event/);
  assert.throws(()=>normalizeCloudflareEmailEvent({...event(),payload:{...event().payload,terminal:false}}),/invalid_email_lifecycle_event/);
  assert.equal(projectEmailLifecycle(["a@example.net"],[normalizeCloudflareEmailEvent(event())]).status,"delivered");
});
test("recipient-scoped lifecycle, replay, late deferral and complaint",async()=>{
  const {sql,env}=fixture();
  assert.equal((await applyCloudflareEmailEvent(env,event())).status,"accepted");
  assert.equal((await applyCloudflareEmailEvent(env,event("deferred","2","b@example.net"))).status,"delayed");
  assert.equal((await applyCloudflareEmailEvent(env,event("delivered","3","b@example.net"))).status,"delivered");
  assert.equal((await applyCloudflareEmailEvent(env,event("deferred","4","b@example.net","2026-12-18T00:07:00Z"))).status,"delivered");
  assert.equal((await applyCloudflareEmailEvent(env,event("complained","5","a@example.net"))).status,"complained");
  assert.equal((await applyCloudflareEmailEvent(env,event())).status,"complained");
  assert.equal(sql.prepare("SELECT count(*) n FROM email_events").get().n,5);
  // Crash/replay repair.
  sql.exec("UPDATE email_logs SET status='accepted'");
  assert.equal((await applyCloudflareEmailEvent(env,event())).status,"complained");
});
test("unowned event or unknown recipient does not write; queue retries instead of ack",async()=>{
  const {sql,env}=fixture();
  await assert.rejects(applyCloudflareEmailEvent(env,{...event(),metadata:{...event().metadata,accountId:"other"}}),/provider_account_mismatch/);
  let acks=0,retries=0;
  await consumeCloudflareEmailEvents({queue:"agentsam-email-events",messages:[{body:event("bounced","x","not-ours@example.net"),ack(){acks++},retry(){retries++}},{body:event("bounced"),ack(){acks++},retry(){retries++}}]},env);
  assert.equal(acks,1); assert.equal(retries,1);
  assert.equal(sql.prepare("SELECT count(*) n FROM email_events").get().n,1);
});
