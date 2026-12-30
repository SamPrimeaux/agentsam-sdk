import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createProviderUsageCollector, startProviderUsage } from "./provider-usage-accounting.ts";
import { calculateModelCost } from "../../../../../src/models/catalog.js";
import { resolveProviderPricing } from "../../../../../src/models/provider-pricing.js";

function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE agentsam_usage_events(id TEXT PRIMARY KEY,account_id TEXT,conversation_id TEXT,session_id TEXT,source_client TEXT,usage_kind TEXT,provider TEXT,model_key TEXT,mode TEXT,event_type TEXT,requested_service_tier TEXT,status TEXT,cost_basis TEXT,reason TEXT,created_at_unix INTEGER,provider_request_id TEXT,actual_service_tier TEXT,input_tokens INT,cached_input_tokens INT,cache_write_tokens INT,output_tokens INT,reasoning_tokens INT,total_tokens INT,cost_usd REAL,duration_ms INT,error_code TEXT);
    CREATE TABLE agentsam_model_pricing(provider TEXT,model_key TEXT,pricing_kind TEXT,is_active INT,effective_from TEXT,effective_to TEXT,input_rate_per_mtok REAL,output_rate_per_mtok REAL,cache_read_rate_per_mtok REAL,cache_write_5m_rate_per_mtok REAL,long_ctx_threshold_tokens INT,long_ctx_input_rate_per_mtok REAL,long_ctx_output_rate_per_mtok REAL,rate_card_json TEXT,source_url TEXT,source_verified_at TEXT);
    INSERT INTO agentsam_model_pricing VALUES('meta','muse-ember-1.1','standard',1,'2020-01-01',NULL,0.07,0.35,0.002,0,NULL,NULL,NULL,'{}','docs','2026-12-29');`);
  const db = { prepare(query: string) { const stmt = sql.prepare(query); return { bind(...args: any[]) { return { async first() { return stmt.get(...args); }, async run() { return stmt.run(...args); } }; } }; } };
  return {db, sql};
}

test("Meta and OpenAI-compatible final usage is cumulative and reasoning is not double billed", () => {
  const c = createProviderUsageCollector("meta");
  c.observe({id:"chatcmpl_test",model:"muse-ember-1.1",usage:{prompt_tokens:1000,completion_tokens:1}});
  c.observe({id:"chatcmpl_test",usage:{prompt_tokens:1000,prompt_tokens_details:{cached_tokens:800},completion_tokens:100,completion_tokens_details:{reasoning_tokens:50}}});
  assert.deepEqual(c.snapshot().usage,{input_tokens:1000,cached_input_tokens:800,cache_write_tokens:0,output_tokens:100,reasoning_tokens:50,total_tokens:1100});
  assert.equal(c.snapshot().providerRequestId,"chatcmpl_test");
});

test("Anthropic separates cached input; Gemini counts reasoning as billed output", () => {
  const a=createProviderUsageCollector("anthropic");
  a.observe({message:{id:"msg_1",usage:{input_tokens:10,cache_read_input_tokens:20,cache_creation_input_tokens:30,output_tokens:1}}});
  a.observe({usage:{output_tokens:9}});
  assert.deepEqual(a.snapshot().usage,{input_tokens:60,cached_input_tokens:20,cache_write_tokens:30,output_tokens:9,reasoning_tokens:0,total_tokens:69});
  const g=createProviderUsageCollector("gemini");
  g.observe({usageMetadata:{promptTokenCount:100,cachedContentTokenCount:10,candidatesTokenCount:20,thoughtsTokenCount:30}});
  assert.equal(g.snapshot().usage?.output_tokens,50);
  assert.equal(g.snapshot().usage?.reasoning_tokens,30);
});

test("persist before dispatch, settle priced usage once, retain account and request correlation", async () => {
  const {db,sql}=fixture();
  const receipt=await startProviderUsage(db,{accountId:"acct_a",provider:"meta",modelId:"muse-ember-1.1",conversationId:"conv_1",runMode:"agent"});
  assert.equal(sql.prepare("SELECT status FROM agentsam_usage_events").get()?.status,"pending");
  const c=createProviderUsageCollector("meta");
  c.observe({id:"chatcmpl_1",model:"muse-ember-1.1",usage:{prompt_tokens:1000,prompt_tokens_details:{cached_tokens:800},completion_tokens:100}});
  await Promise.all([receipt.finish({...c.snapshot(),status:"ok"},calculateModelCost),receipt.finish({usage:null,status:"cancelled"},calculateModelCost)]);
  const row=sql.prepare("SELECT * FROM agentsam_usage_events").get()!;
  assert.equal(row.cost_basis,"api_metered");
  assert.ok(Math.abs(Number(row.cost_usd)-(200*0.07+800*0.002+100*0.35)/1e6)<1e-12);
  assert.equal(row.account_id,"acct_a");
  assert.equal(row.conversation_id,"conv_1");
  assert.equal(row.provider_request_id,"chatcmpl_1");
  assert.equal(row.status,"ok");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM agentsam_usage_events").get()?.n,1);
});

test("unreported usage and unknown price are not classified as metered free work", async () => {
  const {db,sql}=fixture();
  const a=await startProviderUsage(db,{accountId:"acct_a",provider:"openai",modelId:"unknown"});
  await a.finish({usage:null,status:"failed",errorCode:"provider_http_400"},calculateModelCost);
  const b=await startProviderUsage(db,{accountId:"acct_a",provider:"gemini",modelId:"unknown"});
  await b.finish({usage:{input_tokens:100,cached_input_tokens:0,cache_write_tokens:0,output_tokens:12,reasoning_tokens:0,total_tokens:112},status:"ok"},calculateModelCost);
  const rows=sql.prepare("SELECT provider,status,cost_basis,error_code FROM agentsam_usage_events ORDER BY rowid").all();
  assert.equal(rows[0].cost_basis,"usage_unreported");
  assert.equal(rows[0].error_code,"provider_http_400");
  assert.equal(rows[1].provider,"google");
  assert.equal(rows[1].cost_basis,"unpriced_model");
});

test("long-context cache pricing and incomplete requests retain explicit accounting basis", async () => {
  const {db,sql}=fixture();
  sql.exec("INSERT INTO agentsam_model_pricing VALUES('meta','muse-ember-1.0','standard',1,'2020-01-01',NULL,0.1,0.5,0.004,0,200000,0.3,1.5,'{}','docs','2026-12-22')");
  const receipt=await startProviderUsage(db,{accountId:"acct_a",provider:"meta",modelId:"muse-ember-1.0"});
  const collector=createProviderUsageCollector("meta");
  collector.observeRequestId("req_1");
  collector.observe({usage:{prompt_tokens:210000,prompt_tokens_details:{cached_tokens:200000},completion_tokens:1000}});
  await receipt.finish({...collector.snapshot(),status:"cancelled"},calculateModelCost,resolveProviderPricing({provider:"meta",provider_model_id:"muse-ember-1.0"}));
  const row=sql.prepare("SELECT * FROM agentsam_usage_events").get()!;
  assert.equal(row.cost_basis,"api_metered_partial");
  assert.equal(row.provider_request_id,"req_1");
  assert.ok(Math.abs(Number(row.cost_usd)-(10000*0.3+200000*0.012+1000*1.5)/1e6)<1e-12);
});

test("a missing account or rejected insert cannot produce a dispatch receipt", async () => {
  const {db}=fixture();
  await assert.rejects(startProviderUsage(db,{accountId:"",provider:"meta",modelId:"muse-ember-1.1"}),/usage_account_authority_unavailable/);
  const rejected={prepare(){return {bind(){return {async first(){return null;},async run(){return {success:false};}};}};}};
  await assert.rejects(startProviderUsage(rejected,{accountId:"acct_a",provider:"meta",modelId:"muse-ember-1.1"}),/usage_receipt_not_persisted/);
});
