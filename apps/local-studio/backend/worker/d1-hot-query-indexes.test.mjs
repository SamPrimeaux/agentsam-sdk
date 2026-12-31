import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { listPluginTools } from '@inneranimalmedia/agentsam-sdk/plugins';

const migration = readFileSync(new URL('../migrations/1506_d1_hot_query_indexes.sql', import.meta.url), 'utf8');
const rollback = readFileSync(new URL('../migrations-rollback/1506_d1_hot_query_indexes.rollback.sql', import.meta.url), 'utf8');
const settingsSource = readFileSync(new URL('./github-app-settings.js', import.meta.url), 'utf8');
const eventWhere = settingsSource.match(/const eventWhere = `([^`]+)`;/)?.[1];

test('index-only migration preserves results, accelerates hot paths and rolls back without touching data', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE oauth_refresh_tokens(id TEXT PRIMARY KEY, family_id TEXT, revoked_at_unix INTEGER);
    CREATE TABLE oauth_access_tokens(id TEXT PRIMARY KEY, refresh_token_id TEXT, revoked_at_unix INTEGER);
    CREATE TABLE agentsam_error_log(id TEXT PRIMARY KEY, account_id TEXT, created_at INTEGER, resolved INTEGER, source TEXT, error_type TEXT, error_code TEXT);
    CREATE INDEX old_error_account ON agentsam_error_log(account_id,created_at);
    CREATE TABLE security_findings(id TEXT PRIMARY KEY, secret_id TEXT, tenant_id TEXT, status TEXT);
    CREATE INDEX old_findings ON security_findings(secret_id,tenant_id,status);
    CREATE TABLE secret_audit_log(id TEXT PRIMARY KEY, account_id TEXT, tenant_id TEXT, created_at INTEGER, user_id TEXT);
    CREATE INDEX old_audit ON secret_audit_log(account_id,created_at);
    CREATE TABLE agentsam_plugins(id TEXT PRIMARY KEY, plugin_key TEXT UNIQUE, transport TEXT, plugin_kind TEXT);
    CREATE TABLE agentsam_plugin_installations(id TEXT PRIMARY KEY, account_id TEXT, plugin_id TEXT, enabled INTEGER);
    CREATE INDEX old_install ON agentsam_plugin_installations(account_id,plugin_id);
    CREATE TABLE agentsam_tools(id TEXT PRIMARY KEY, account_id TEXT, plugin_key TEXT, is_active INTEGER,
      connector_priority INTEGER, sort_priority INTEGER, tool_name TEXT, input_schema TEXT);
    CREATE TABLE agentsam_webhook_events(id TEXT PRIMARY KEY, provider TEXT, signature_valid INTEGER, metadata_json TEXT, account_id TEXT, received_at_unix INTEGER);
    CREATE INDEX old_webhook ON agentsam_webhook_events(account_id,provider,received_at_unix);
    INSERT INTO agentsam_plugins VALUES ('p','demo','mcp','oauth'),('off','off','mcp','oauth');
    INSERT INTO agentsam_plugin_installations VALUES ('i1','acct','p',1),('i2','acct','p',1),('i3','acct','off',0);
    INSERT INTO agentsam_tools VALUES ('global',NULL,'demo',1,1,1,'global','{}'),('owned','acct','demo',1,1,2,'owned','{}'),
      ('foreign','other','demo',1,1,3,'foreign','{}'),('disabled','acct','off',1,1,4,'disabled','{}');
    INSERT INTO agentsam_webhook_events VALUES
      ('assigned','github',1,'{"app_id":"a","hook_id":"h"}','acct',99999),
      ('unassigned','github',1,'{"app_id":"a","hook_id":"h","receiver":"github-app"}',NULL,99998),
      ('other-account','github',1,'{"app_id":"a","hook_id":"h"}','other',99997),
      ('unsigned','github',0,'{"app_id":"a","hook_id":"h"}','acct',99996),
      ('wrong-app','github',1,'{"app_id":"b","hook_id":"h"}','acct',99995),
      ('wrong-hook','github',1,'{"app_id":"a","hook_id":"x"}','acct',99994),
      ('unassigned-wrong-receiver','github',1,'{"app_id":"a","hook_id":"h","receiver":"other"}',NULL,99993),
      ('bad-json','github',1,'{invalid','acct',99992);
    WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<4000)
      INSERT INTO oauth_refresh_tokens SELECT 'r'||n, 'family'||n, CASE WHEN n%100=0 THEN n END FROM nums;
    INSERT INTO oauth_access_tokens SELECT 'a'||id,id,CASE WHEN family_id='family100' THEN 1 END FROM oauth_refresh_tokens;
    WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<4000)
      INSERT INTO agentsam_error_log SELECT 'e'||n,'acct'||(n%30),n,CASE WHEN n%4=0 THEN 0 ELSE 1 END,'source',CASE WHEN n%23=0 THEN 'tool_execution' ELSE 'other' END,CASE WHEN n%97=0 THEN 'deploy_trail_gate' END FROM nums;
    WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<4000)
      INSERT INTO security_findings SELECT 's'||n,'secret'||n,'tenant'||(n%70),CASE WHEN n%20=0 THEN 'open' ELSE 'closed' END FROM nums;
    WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<4000)
      INSERT INTO secret_audit_log SELECT 'l'||n,'acct'||(n%100),'tenant'||(n%70),n,'user' FROM nums;
    WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<4000)
      INSERT INTO agentsam_tools SELECT 't'||n,'other-account'||n,'demo',1,1,n,'tool'||n,'{}' FROM nums;
    WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<4000)
      INSERT INTO agentsam_webhook_events SELECT 'w'||n,'github',1,'{"app_id":"unrelated","hook_id":"other"}','acct',99999-n FROM nums;
  `);
  let toolQuery;
  const shim = { prepare(sql) { return { bind(...args) { toolQuery = { sql, args }; return { all: async () => ({ results: db.prepare(sql).all(...args) }) }; } }; } };
  assert.deepEqual((await listPluginTools(shim,{accountId:'acct'})).map(x=>x.id), ['global','owned']);
  const originalToolSql = `SELECT t.id FROM agentsam_tools t JOIN agentsam_plugins p ON p.plugin_key=t.plugin_key
    WHERE t.is_active=1 AND (t.account_id=? OR t.account_id IS NULL)
    AND EXISTS (SELECT 1 FROM agentsam_plugin_installations i
      WHERE i.plugin_id=p.id AND i.account_id=? AND (?=1 OR i.enabled=1))
    ORDER BY t.connector_priority,t.sort_priority,t.tool_name`;
  assert.deepEqual(db.prepare(originalToolSql).all('acct','acct',0).map(x=>x.id),
    (await listPluginTools(shim,{accountId:'acct'})).map(x=>x.id));
  const queries = [
    ['family', 'SELECT 1 AS revoked FROM oauth_refresh_tokens WHERE family_id = ? AND revoked_at_unix IS NOT NULL UNION ALL SELECT 1 FROM oauth_access_tokens t JOIN oauth_refresh_tokens rt ON rt.id=t.refresh_token_id WHERE rt.family_id = ? AND t.revoked_at_unix IS NOT NULL LIMIT 1', ['family101','family101'], ['idx_oauth_refresh_family_revoked','idx_oauth_access_refresh_revoked']],
    ['revoked family', 'SELECT 1 AS revoked FROM oauth_refresh_tokens WHERE family_id = ? AND revoked_at_unix IS NOT NULL UNION ALL SELECT 1 FROM oauth_access_tokens t JOIN oauth_refresh_tokens rt ON rt.id=t.refresh_token_id WHERE rt.family_id = ? AND t.revoked_at_unix IS NOT NULL LIMIT 1', ['family100','family100'], ['idx_oauth_refresh_family_revoked']],
    ['errors', "SELECT account_id,error_type,COUNT(*) AS c,MAX(id) AS latest_id FROM agentsam_error_log WHERE created_at >= ? AND COALESCE(resolved,0)=0 AND NOT (source='agentsam_tool_call_log' AND error_type='db_write_failure') GROUP BY account_id,error_type HAVING c>=?", [3900,1], ['idx_agentsam_error_log_unresolved_created']],
    ['security', "SELECT DISTINCT tenant_id FROM security_findings WHERE status='open' AND tenant_id IS NOT NULL AND trim(tenant_id)!='' UNION SELECT DISTINCT tenant_id FROM secret_audit_log WHERE created_at>=? AND tenant_id IS NOT NULL AND trim(tenant_id)!=''", [3900], ['idx_security_findings_open_tenant','idx_secret_audit_tenant_created']],
    ['tenant audit', "SELECT COUNT(*) AS c FROM secret_audit_log WHERE tenant_id=? AND created_at>=? AND (?='' OR user_id IS NULL OR user_id=?)", ['tenant4',3500,'user','user'], ['idx_secret_audit_tenant_created']],
    ['retention', "SELECT id FROM agentsam_error_log WHERE error_type='tool_execution' AND created_at<?", [100], ['idx_agentsam_error_log_tool_execution_retention']],
    ['deploy retention', "SELECT id FROM agentsam_error_log WHERE error_code='deploy_trail_gate' AND created_at<?", [100], ['idx_agentsam_error_log_deploy_gate_retention']],
    ['tool registry', toolQuery.sql, toolQuery.args, ['idx_agentsam_tools_active_plugin_account']],
    ['github deliveries', 'SELECT id FROM agentsam_webhook_events WHERE '+eventWhere+' ORDER BY received_at_unix DESC LIMIT 25', [1,'a','h','acct','h'], ['idx_github_webhook_app_hook_received']],
  ];
  const result = ([,sql,args]) => db.prepare(sql).all(...args).map(row=>JSON.stringify(row)).sort();
  const before = queries.map(result);
  assert.deepEqual(before.at(-1), ['{"id":"assigned"}','{"id":"unassigned"}']);
  const plan = ([,sql,args]) => db.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(x=>x.detail).join('\n');
  const beforePlans=queries.map(plan);
  db.exec(migration);
  db.exec(migration); // Idempotent, no duplicate indexes.
  db.exec('ANALYZE');
  queries.forEach((q,i)=>{
    assert.deepEqual(result(q), before[i], q[0]+' result parity');
    const afterPlan=plan(q);
    for(const index of q[3]) assert.ok(afterPlan.includes(index), q[0]+' expected '+index+'\n'+afterPlan);
    console.log(q[0]+': '+beforePlans[i].replaceAll('\n',' | ')+' -> '+afterPlan.replaceAll('\n',' | '));
  });
  assert.deepEqual((await listPluginTools(shim,{accountId:'acct',includeDisabledPlugins:true})).map(x=>x.id), ['global','owned','disabled']);
  // Rollback removes only indexes, not rows or pre-existing indexes.
  db.exec(rollback);
  queries.forEach((q,i)=>assert.deepEqual(result(q),before[i],q[0]+' rollback parity'));
  assert.equal(db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'").get().c,0);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  db.close();
});

