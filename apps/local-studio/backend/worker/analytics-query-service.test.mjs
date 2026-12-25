import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { handleAnalyticsQueryRequest } from "./analytics-query-service.js";

function d1(sqlite) {
  return {
    prepare(sql) {
      return {
        all() { return { results: sqlite.prepare(sql).all() }; },
        bind(...values) {
          return {
            async first() { return sqlite.prepare(sql).get(...values) || null; },
            async all() { return { results: sqlite.prepare(sql).all(...values) }; },
            async run() { return sqlite.prepare(sql).run(...values); },
          };
        },
      };
    },
  };
}

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE agentsam_analytics (
      id TEXT PRIMARY KEY, schema_name TEXT, account_id TEXT, tenant_id TEXT,
      workspace_id TEXT, repository_id TEXT, git_sha TEXT, run_id TEXT, receipt_id TEXT,
      event_kind TEXT, domain TEXT, operation TEXT, outcome TEXT,
      source_client TEXT, source_table TEXT, source_id TEXT, provider TEXT, model_key TEXT, tool_key TEXT,
      duration_ms INTEGER, queue_wait_ms INTEGER, external_wait_ms INTEGER, active_model_ms INTEGER,
      input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
      cost_usd REAL DEFAULT 0, cost_basis TEXT, attempt_count INTEGER DEFAULT 1, retry_count INTEGER DEFAULT 0,
      plan_points REAL, score_family TEXT, score_value REAL, weights_version TEXT,
      error_code TEXT, failure_origin TEXT, artifact_ref TEXT, dimensions_json TEXT, metrics_json TEXT,
      dedup_key TEXT, created_at_unix INTEGER NOT NULL
    );
    CREATE TABLE agentsam_tool_call_log (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, tool_key TEXT NOT NULL,
      status TEXT NOT NULL, error_code TEXT NOT NULL DEFAULT '', failure_origin TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
      cost_basis TEXT NOT NULL DEFAULT 'unknown', created_at_unix INTEGER NOT NULL
    );
    CREATE TABLE agentsam_usage_events (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider TEXT NOT NULL, model_key TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0, cached_input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0, created_at_unix INTEGER NOT NULL,
      input_neurons REAL NOT NULL DEFAULT 0, cached_input_neurons REAL NOT NULL DEFAULT 0,
      output_neurons REAL NOT NULL DEFAULT 0, cache_savings_neurons REAL NOT NULL DEFAULT 0,
      total_neurons REAL NOT NULL DEFAULT 0, conversion_tokens INTEGER NOT NULL DEFAULT 0,
      neuron_estimate_status TEXT NOT NULL DEFAULT 'unreported', neuron_pricing_source TEXT,
      neuron_pricing_as_of TEXT, session_affinity_hash TEXT,
      requires_paid_billing_method INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE agentsam_agent_run (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, mode TEXT NOT NULL, surface TEXT,
      status TEXT NOT NULL, error_code TEXT, model_call_count INTEGER NOT NULL DEFAULT 0,
      tool_call_count INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
      created_at_unix INTEGER NOT NULL, updated_at_unix INTEGER NOT NULL, latency_ms INTEGER
    );
    CREATE TABLE orders (id TEXT PRIMARY KEY, account_id TEXT, status TEXT, total_cents INTEGER, created_at TEXT);
    CREATE TABLE finance_transactions (id TEXT PRIMARY KEY, account_id TEXT, date TEXT, amount_cents INTEGER, direction TEXT, is_business INTEGER DEFAULT 0);
  `);
  const now = Math.floor(Date.now() / 1000);
  const iso = new Date(now * 1000 - 60_000).toISOString();
  sqlite.prepare(`INSERT INTO agentsam_analytics
    (id,schema_name,account_id,tenant_id,event_kind,domain,operation,outcome,duration_ms,cost_usd,created_at_unix)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run("event-a", "agentsam.metric-event.v1", "account_A", "account_A", "operation", "commerce", "order.sync", "success", 80, 0.01, now - 10);
  sqlite.prepare(`INSERT INTO agentsam_analytics
    (id,schema_name,account_id,tenant_id,event_kind,domain,operation,outcome,duration_ms,cost_usd,error_code,created_at_unix)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run("event-b", "agentsam.metric-event.v1", "account_B", "account_B", "operation", "commerce", "order.delete", "failed", 900, 99, "should_not_leak", now - 9);
  sqlite.prepare(`INSERT INTO agentsam_tool_call_log
    (id,account_id,tool_key,status,error_code,failure_origin,duration_ms,cost_usd,cost_basis,created_at_unix)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run("tool-a", "account_A", "catalog.search", "success", "", null, 120, 0.25, "api_metered", now - 8);
  sqlite.prepare(`INSERT INTO agentsam_tool_call_log
    (id,account_id,tool_key,status,error_code,failure_origin,duration_ms,cost_usd,cost_basis,created_at_unix)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run("tool-b", "account_B", "billing.refund", "error", "should_not_leak", "tool", 900, 9000, "api_metered", now - 7);
  sqlite.prepare(`INSERT INTO agentsam_usage_events
    (id,account_id,provider,model_key,input_tokens,cached_input_tokens,output_tokens,reasoning_tokens,cost_usd,created_at_unix)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run("usage-a", "account_A", "openai", "gpt-test", 100, 20, 40, 10, 0.005, now - 6);
  sqlite.prepare(`INSERT INTO agentsam_usage_events
    (id,account_id,provider,model_key,input_tokens,cached_input_tokens,output_tokens,reasoning_tokens,cost_usd,created_at_unix)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run("usage-b", "account_B", "other", "private-model", 9000, 0, 9000, 0, 9000, now - 5);
  sqlite.prepare(`INSERT INTO agentsam_agent_run
    (id,account_id,mode,surface,status,error_code,model_call_count,tool_call_count,input_tokens,output_tokens,cost_usd,created_at_unix,updated_at_unix,latency_ms)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run("run-a", "account_A", "work", "chat", "completed", null, 1, 1, 100, 40, 0.005, now - 4, now - 3, 250);
  sqlite.prepare(`INSERT INTO agentsam_agent_run
    (id,account_id,mode,surface,status,error_code,model_call_count,tool_call_count,input_tokens,output_tokens,cost_usd,created_at_unix,updated_at_unix,latency_ms)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run("run-b", "account_B", "work", "chat", "failed", "should_not_leak", 1, 0, 9000, 0, 9000, now - 2, now - 1, 900);
  sqlite.prepare("INSERT INTO orders (id,account_id,status,total_cents,created_at) VALUES (?,?,?,?,?)").run("order-a", "account_A", "paid", 10000, iso);
  sqlite.prepare("INSERT INTO orders (id,account_id,status,total_cents,created_at) VALUES (?,?,?,?,?)").run("order-b", "account_B", "paid", 900000, iso);
  sqlite.prepare("INSERT INTO finance_transactions (id,account_id,date,amount_cents,direction,is_business) VALUES (?,?,?,?,?,?)").run("finance-a", "account_A", iso, 5000, "credit", 1);
  sqlite.prepare("INSERT INTO finance_transactions (id,account_id,date,amount_cents,direction,is_business) VALUES (?,?,?,?,?,?)").run("personal-a", "account_A", iso, 999999, "credit", 0);
  sqlite.prepare("INSERT INTO finance_transactions (id,account_id,date,amount_cents,direction,is_business) VALUES (?,?,?,?,?,?)").run("finance-b", "account_B", iso, 900000, "credit", 1);
  return { sqlite, env: { DB: d1(sqlite) } };
}

test("Local Studio analytics routes are login-first and account-scoped across D1, finance and tool usage", async () => {
  const { sqlite, env } = fixture();
  try {
    let graphCalls = 0;
    env.__agentsamTestCfClient = {
      accountId: "cf-account-real",
      async request(method, path, options = {}) {
        if (method === "POST" && path.endsWith("/graphql")) {
          graphCalls += 1;
          assert.equal(options.body.variables.accountTag, "cf-account-real");
          if (options.body.query.includes("durableObjectsInvocationsAdaptiveGroups")) {
            return { raw: { data: { viewer: { accounts: [{
              durableObjects: [{ sum: { requests: 107, errors: 6 }, dimensions: { scriptName: "agentsam-go-worker" } }],
              durableObjectStorage: [{ sum: { rowsRead: 119, rowsWritten: 4, activeTime: 543 }, dimensions: { scriptName: "agentsam-go-worker" } }],
              workers: [{ sum: { requests: 500, errors: 2, subrequests: 40, wallTime: 74000 }, dimensions: { scriptName: "agentsam-sdk" } }],
            }] } } } };
          }
          return {
            raw: {
              data: {
                viewer: {
                  accounts: [{
                    requests: [{ count: 190 }, { count: 10 }],
                    byStatus: [
                      { count: 190, dimensions: { edgeResponseStatus: 200 } },
                      { count: 10, dimensions: { edgeResponseStatus: 500 } },
                    ],
                  }],
                },
              },
            },
          };
        }
        assert.equal(method, "GET");
        if (path.includes("/containers/applications")) return { result: [
          { id: "app-1", name: "agentsam-go-worker-agentsamgoruntime", configuration: { image: "registry/agentsam-go-worker:latest" }, observability: { logs: { enabled: true } }, instances: 1, max_instances: 20, health: "healthy" },
          { id: "app-2", name: "agentsamremix-sandbox", configuration: { image: "registry/sandbox:latest" }, instances: 0, max_instances: 5 },
        ] };
        if (path.endsWith("/containers/usage")) return { result: { usage: { instances: 1, vcpus: 0.5, memory_mib: 512, disk_mb: 1024 }, maximum: { vcpus: 10, memory_mib: 8192, disk_mb: 20480 }, utilization: { vcpus: 5, memory_mib: 6.25, disk_mb: 5 } } };
        if (path.endsWith("/basin-catalog")) return { result: { warehouses: [{ id: "warehouse-1", name: "agentsam-analytics" }] } };
        if (path.endsWith("/pipelines/v1/pipelines")) return { result: [{ id: "pipeline-1", name: "agentsam-activity", status: "running" }] };
        throw new Error("unexpected_cloudflare_path");
      },
    };
    const health = await handleAnalyticsQueryRequest(new Request("https://localhost/api/analytics/health-dashboard?range=30d&account_id=account_B"), env, "account_A");
    assert.equal(health.status, 200, JSON.stringify(health.body));
    assert.equal(health.body.app.available, true);
    assert.equal(health.body.app.totals.events, 3);
    assert.equal(health.body.app.totals.successes, 3);
    assert.equal(health.body.app.totals.failures, 0);
    assert.equal(health.body.app.totals.costUsd, 0.005);
    assert.ok(health.body.app.operations.some((row) => row.operation === "catalog.search"));
    assert.ok(health.body.app.operations.some((row) => row.operation === "agent.run"));
    assert.ok(!health.body.app.failures.some((row) => row.error_code === "should_not_leak"));
    assert.equal(health.body.edge.available, true);
    assert.equal(health.body.edge.requests, 200);
    assert.equal(health.body.edge.errors, 10);
    assert.equal(health.body.edge.errorRate, 5);
    assert.equal(health.body.edge.byStatus.length, 2);
    assert.equal(graphCalls, 2);
    assert.equal(health.body.cloudflare.available, true);
    assert.equal(health.body.cloudflare.containers.length, 2);
    assert.equal(health.body.cloudflare.containers[0].instancesActive, 1);
    assert.equal(health.body.cloudflare.containers[0].observabilityLogs, true);
    assert.equal(health.body.cloudflare.containerUsage.instances, 1);
    assert.equal(health.body.cloudflare.durableObjects.requests, 107);
    assert.equal(health.body.cloudflare.durableObjects.errors, 6);
    assert.equal(health.body.cloudflare.durableObjects.rowsRead, 119);
    assert.equal(health.body.cloudflare.workers[0].script, "agentsam-sdk");
    const longRange = await handleAnalyticsQueryRequest(new Request("https://localhost/api/analytics/health-dashboard?range=90d"), env, "account_A");
    assert.equal(longRange.body.edge.available, false);
    assert.equal(longRange.body.edge.reason, "cloudflare_analytics_retention_limit");
    assert.equal(graphCalls, 3, "platform GraphQL caps at 31 days instead of refusing");
    assert.equal(health.body.basin.enabled, true);
    assert.equal(health.body.basin.status, "connected");
    assert.equal(health.body.basin.warehouses[0].id, "warehouse-1");
    assert.equal(health.body.basin.pipelines[0].id, "pipeline-1");
    assert.equal(health.body.dataAvailability.basin, true);

    // "/api/analytics/health" belongs to the portable package section, never the aggregated dashboard.
    const packageHealth = await handleAnalyticsQueryRequest(new Request("https://localhost/api/analytics/health?range=30d"), env, "account_A");
    assert.equal(packageHealth.status, 200, JSON.stringify(packageHealth.body));
    assert.ok(packageHealth.body.summary && typeof packageHealth.body.summary === "object", "package health read model has a summary");
    assert.equal(packageHealth.body.app, undefined, "aggregated dashboard shape must not answer the package path");

    const finance = await handleAnalyticsQueryRequest(new Request("https://localhost/api/analytics/financial?range=30d&account_id=account_B"), env, "account_A");
    assert.equal(finance.status, 200);
    assert.equal(finance.body.metrics.find((row) => row.id === "revenue").value, 100);
    assert.equal(finance.body.metrics.find((row) => row.id === "income").value, 50);
    assert.equal(finance.body.metrics.find((row) => row.id === "tracked_usage_cost").value, 0.255); // tool ledger + model usage ledger

    const anonymous = await handleAnalyticsQueryRequest(new Request("https://localhost/api/analytics/financial"), env, null);
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.error, "authenticated_account_required");
    const logs = await handleAnalyticsQueryRequest(new Request("https://localhost/api/analytics/logs/recent?window=180"), env, "account_A");
    assert.equal(logs.status, 200);
    assert.equal(logs.body.source, "AgentSam D1 tool-call ledger");
    assert.ok(logs.body.logs.some((row) => row.route === "tool:catalog.search"));
    assert.ok(!logs.body.logs.some((row) => row.errorCode === "should_not_leak"));
  } finally {
    sqlite.close();
  }
});

test("security receipt import, deduplication, coverage validation and account-scoped read", async () => {
  const {sqlite,env} = fixture();
  try {
    const events = [];
    env.AGENTSAM_ACTIVITY = {async send(batch){events.push(...batch);}};
    const url = "https://localhost/api/analytics/security";
    const summary = {
      scanner:"agentsam-sca",schema_version:1,checked_at:new Date().toISOString(),status:"clean",
      repository:"owner/repo",dependency_count:2,checked_count:2,dependency_complete:true,boundary_complete:true,
      ast_files:3,browser_reachable_files:2,browser_roots:1,finding_count:0,vulnerability_count:0,boundary_count:0,
      merkle_root:"sha256:"+"a".repeat(64),metadata_root:"sha256:"+"b".repeat(64)
    };
    const post = (body,origin="https://localhost")=>new Request(url,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
    assert.equal((await handleAnalyticsQueryRequest(post(summary,"https://elsewhere.test"),env,"account_A")).status,403);
    assert.equal((await handleAnalyticsQueryRequest(post({...summary,checked_count:1}),env,"account_A")).status,400);
    const created = await handleAnalyticsQueryRequest(post(summary),env,"account_A");
    assert.equal(created.status,201);
    assert.equal(created.body.basin.ok,true);
    assert.equal(events.length,1);
    const duplicate = await handleAnalyticsQueryRequest(post(summary),env,"account_A");
    assert.equal(duplicate.body.duplicate,true);
    assert.equal(events.length,1);
    const own = await handleAnalyticsQueryRequest(new Request(url+"?range=All&account_id=account_B"),env,"account_A");
    assert.equal(own.status,200);
    assert.equal(own.body.scans.length,1);
    assert.equal(own.body.scans[0].status,"clean");
    assert.equal(own.body.scans[0].metrics.checked_count,2);
    assert.equal(own.body.scans[0].source,"user_imported");
    const other = await handleAnalyticsQueryRequest(new Request(url),env,"account_B");
    assert.equal(other.body.scans.length,0);
    assert.equal((await handleAnalyticsQueryRequest(new Request(url),env,null)).status,401);
  } finally {sqlite.close();}
});

test("runtime probe history reads only the authorized connection and account", async () => {
  const {sqlite,env} = fixture();
  sqlite.exec("CREATE TABLE terminal_connections(account_id TEXT,id TEXT); INSERT INTO terminal_connections VALUES ('acct-a','conn_a'),('acct-b','conn_b');");
  const insert=sqlite.prepare("INSERT INTO agentsam_analytics(id,account_id,source_table,source_id,domain,operation,outcome,duration_ms,created_at_unix,dimensions_json,metrics_json) VALUES (?,?,'terminal_connections',?,'runtime','runtime.verify','success',0,1,'{}','{}')");
  insert.run("probe-event-a","acct-a","conn_a");
  insert.run("probe-event-b","acct-b","conn_a");
  const req = (id)=>new Request("https://studio.test/api/analytics/runtime-probes?connection="+id);
  const result=await handleAnalyticsQueryRequest(req("conn_a"),env,"acct-a");
  assert.equal(result.status,200);
  assert.equal(result.body.source,"d1_analytics_mirror");
  assert.equal(result.body.basin_read_verified,false);
  assert.deepEqual(result.body.events.map(e=>e.id),["probe-event-a"]);
  assert.equal(result.body.events[0].durationMs,0);
  assert.equal((await handleAnalyticsQueryRequest(req("conn_b"),env,"acct-a")).status,404);
  sqlite.close();
});

test("authenticated route queries Basin with the actual encrypted account Vault credential and retains immediate D1 evidence", async () => {
  const {sqlite,env}=fixture();
  const {mintVaultMasterKeyV1,importVaultMasterKey,encryptVaultSecret}=await import("@inneranimalmedia/agentsam-vault");
  const originalFetch=globalThis.fetch;
  try {
    env.CLOUDFLARE_ACCOUNT_ID="a".repeat(32);
    env.CLOUDFLARE_API_TOKEN="not-the-basin-token";
    env.VAULT_MASTER_KEY=mintVaultMasterKeyV1();
    sqlite.exec(`CREATE TABLE terminal_connections(account_id TEXT,id TEXT);
      INSERT INTO terminal_connections VALUES ('acct-a','conn_a'),('acct-b','conn_b');
      CREATE TABLE user_secrets(id TEXT PRIMARY KEY,account_id TEXT,secret_name TEXT,service_name TEXT,secret_value_encrypted TEXT,secret_type TEXT,kind TEXT,scopes_json TEXT,expires_at INTEGER,metadata_json TEXT,is_active INTEGER,updated_at INTEGER,last_used_at INTEGER,usage_count INTEGER);`);
    const name="CLOUDFLARE_BASIN_SQL_TOKEN";
    const key=await importVaultMasterKey(env.VAULT_MASTER_KEY);
    const value="dedicated-test-basin-token";
    const ciphertext=await encryptVaultSecret(key,value,"acct-a:cloudflare:"+name);
    sqlite.prepare("INSERT INTO user_secrets VALUES (?,?,?,?,?,'api_key','provider_key','[]',NULL,?,1,1,NULL,0)").run("usec_a","acct-a",name,"cloudflare",ciphertext,JSON.stringify({key_version:1,aad_bound:true}));
    sqlite.prepare("INSERT INTO agentsam_analytics(id,account_id,source_table,source_id,domain,operation,outcome,duration_ms,created_at_unix,dimensions_json,metrics_json) VALUES ('probe-a','acct-a','terminal_connections','conn_a','runtime','runtime.verify','success',0,1,'{}','{}')").run();
    let calls=0;
    globalThis.fetch=async(url,options)=>{
      calls++;
      assert.equal(options.headers.Authorization,"Bearer "+value);
      assert.match(url,/\/basin-sql\/query\/agentsam-analytics$/);
      const {query}=JSON.parse(options.body);
      assert.match(query,/account_id = 'acct-a'/);
      assert.match(query,/source_id = 'conn_a'/);
      return Response.json({success:true,result:{rows:[{event_id:"probe-a",account_id:"acct-a",source_id:"conn_a"}]}});
    };
    const request=(id)=>new Request("https://studio.test/api/analytics/runtime-probes?connection="+id);
    const own=await handleAnalyticsQueryRequest(request("conn_a"),env,"acct-a");
    assert.equal(own.status,200);
    assert.equal(own.body.basin_read_verified,true);
    assert.equal(own.body.basin.eventCount,1);
    assert.deepEqual(own.body.basin.eventIds,["probe-a"]);
    assert.equal(own.body.events[0].durationMs,0);
    assert.ok(!JSON.stringify(own.body).includes(value));
    assert.equal((await handleAnalyticsQueryRequest(request("conn_a"),env,"acct-b")).status,404);
    const other=await handleAnalyticsQueryRequest(request("conn_b"),env,"acct-b");
    assert.equal(other.body.basin.reason,"basin_credential_required");
    assert.equal(other.body.basin.eventCount,null);
    assert.equal(calls,1);
  } finally {globalThis.fetch=originalFetch;sqlite.close();}
});
