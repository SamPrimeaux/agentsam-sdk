import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const migrationUrl = new URL('../migrations/1474_agentsam_communications_core.sql', import.meta.url);

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT);
    INSERT INTO accounts VALUES ('acct_owner','active'),('acct_other','active');

    CREATE TABLE account_cloudflare_resources(account_id TEXT,resource_type TEXT,resource_id TEXT);
    INSERT INTO account_cloudflare_resources VALUES
      ('acct_owner','zone','zone_1'),
      ('acct_owner','zone','zone_3'),
      ('acct_other','zone','zone_3');

    CREATE TABLE agentsam_subagent_profile(id TEXT PRIMARY KEY);
    INSERT INTO agentsam_subagent_profile VALUES ('asp_agent');

    CREATE TABLE domains(
      id TEXT PRIMARY KEY,tenant_id TEXT,project_id INTEGER,client_id TEXT,
      domain_name TEXT NOT NULL,zone_id TEXT NOT NULL,account_id TEXT,
      status TEXT,cloudflare_plan TEXT,notes TEXT,created_at INTEGER,
      updated_at INTEGER,resend_verified INTEGER,resend_region TEXT,
      resend_added_at TEXT,can_send INTEGER,can_receive INTEGER,
      UNIQUE(domain_name)
    );
    INSERT INTO domains VALUES
      ('dom_1','legacy_tenant',NULL,NULL,'example.com','zone_1','cf_acct_1',
       'active',NULL,NULL,100,100,1,'us-east-1','2026-01-01',1,1),
      ('dom_2','legacy_tenant',NULL,NULL,'unmapped.example','zone_2','cf_acct_2',
       'active',NULL,NULL,100,100,1,'us-east-1','2026-01-01',1,1),
      ('dom_3','legacy_tenant',NULL,NULL,'shared.example','zone_3','cf_acct_3',
       'active',NULL,NULL,100,100,0,NULL,NULL,0,0);

    CREATE TABLE resend_emails(
      id TEXT PRIMARY KEY,address TEXT UNIQUE NOT NULL,local_part TEXT NOT NULL,
      domain TEXT NOT NULL,display_name TEXT,label TEXT,purpose TEXT,
      destination_type TEXT,forwards_to TEXT,resend_domain_verified INTEGER,
      resend_region TEXT,can_send INTEGER,can_receive INTEGER,is_worker_route INTEGER,
      worker_name TEXT,client_id TEXT,team_id TEXT,org_id TEXT,status TEXT,
      notes TEXT,created_at INTEGER,updated_at INTEGER,tenant_id TEXT
    );
    INSERT INTO resend_emails VALUES
      ('sender_1','Agent@example.com','Agent','example.com','Agent','Primary',
       'agent','email','["inbox@example.net"]',1,'us-east-1',1,1,0,NULL,
       NULL,NULL,NULL,'active',NULL,100,100,'legacy_tenant'),
      ('sender_2','agent@example.com','agent','example.com','Agent lower','Alias',
       'agent','email',NULL,1,'us-east-1',1,1,0,NULL,
       NULL,NULL,NULL,'active',NULL,101,101,'legacy_tenant'),
      ('sender_3','support@unmapped.example','support','unmapped.example','Support','Support',
       'support','email',NULL,1,'us-east-1',1,1,0,NULL,
       NULL,NULL,NULL,'active',NULL,102,102,'legacy_tenant');

    CREATE TABLE email_routing(
      id INTEGER PRIMARY KEY,from_email TEXT,to_emails TEXT,created_at TEXT,
      updated_at TEXT,status TEXT,destination_type TEXT,resend_verified INTEGER,
      can_send INTEGER,domain TEXT,notes TEXT
    );
    INSERT INTO email_routing VALUES
      (1,'agent@example.com','["inbox@example.net"]','2026-01-01','2026-01-01','active','email',1,1,'example.com','primary'),
      (2,'agent@example.com','["archive@example.net"]','2026-01-02','2026-01-02','active','email',1,1,'example.com','archive'),
      (3,'orphan@example.com','["orphan-inbox@example.net"]','2026-01-03','2026-01-03','active','email',1,1,'example.com','route only');

    CREATE TABLE email_routing_rules(
      domain TEXT,custom_address TEXT,destination TEXT,action TEXT,status TEXT,
      created_at TEXT,PRIMARY KEY(domain,custom_address)
    );
    INSERT INTO email_routing_rules VALUES
      ('example.com','agent@example.com','inbox@example.net','email','active','2026-01-01'),
      ('unmapped.example','support@unmapped.example','support-inbox@example.net','email','active','2026-01-02');

    CREATE TABLE professional_emails(id TEXT PRIMARY KEY,email TEXT);
    INSERT INTO professional_emails VALUES ('pro_1','reserved@example.com');

    CREATE TABLE email_logs(
      id TEXT PRIMARY KEY,to_email TEXT NOT NULL,from_email TEXT NOT NULL,
      subject TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'sent',
      resend_id TEXT UNIQUE,html_content TEXT,text_content TEXT,metadata TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      from_address TEXT,to_address TEXT,user_id TEXT,tenant_id TEXT,
      external_message_id TEXT,provider TEXT
    );
    INSERT INTO email_logs(
      id,to_email,from_email,subject,status,resend_id,external_message_id,
      provider,user_id,tenant_id
    ) VALUES
      ('msg_1','to@example.net','agent@example.com','Hello','sent','re_1','re_1','resend','acct_owner','legacy_tenant'),
      ('msg_2','from@example.net','agent@example.com','Inbound','received','re_2','shared-id','resend','acct_owner','legacy_tenant'),
      ('msg_3','to3@example.net','unknown@external.net','Unowned','sent','re_3','shared-id','resend','unknown_account','legacy_tenant');

    CREATE TABLE received_emails(id TEXT PRIMARY KEY);
    INSERT INTO received_emails VALUES ('msg_1'),('received_1');
    CREATE TABLE email_attachments(
      id TEXT PRIMARY KEY,email_id TEXT,r2_key TEXT,filename TEXT,
      content_type TEXT,size INTEGER,created_at TEXT,
      FOREIGN KEY(email_id) REFERENCES received_emails(id)
    );
    INSERT INTO email_attachments VALUES
      ('att_1','msg_1','mail/one.pdf','one.pdf','application/pdf',12,'2026-01-01'),
      ('att_2','received_1','mail/orphan.pdf','orphan.pdf','application/pdf',24,'2026-01-02');
    CREATE TABLE email_labels(
      id TEXT PRIMARY KEY,email_id TEXT,label TEXT,created_at TEXT,
      FOREIGN KEY(email_id) REFERENCES received_emails(id)
    );
    INSERT INTO email_labels VALUES
      ('lbl_1','msg_1','important','2026-01-01'),
      ('lbl_2','received_1','legacy-label','2026-01-02');
    CREATE TABLE email_threads(
      id TEXT PRIMARY KEY,subject TEXT,from_address TEXT,to_address TEXT,
      email_count INTEGER,last_email_id TEXT,last_email_date TEXT,
      created_at TEXT,updated_at TEXT,
      FOREIGN KEY(last_email_id) REFERENCES received_emails(id)
    );
    INSERT INTO email_threads VALUES
      ('thr_1','Hello','agent@example.com','to@example.net',2,'msg_1','2026-01-01','2026-01-01','2026-01-01'),
      ('thr_2','Legacy inbound','external@example.net','support@unmapped.example',1,'received_1','2026-01-02','2026-01-02','2026-01-02');
    CREATE TABLE email_events(
      id TEXT PRIMARY KEY,event_type TEXT,email_id TEXT,recipient TEXT,
      timestamp TEXT,metadata TEXT,created_at TEXT
    );
    INSERT INTO email_events VALUES
      ('evt_1','delivered','msg_1','to@example.net','2026-01-01','{"source":"resend"}','2026-01-01'),
      ('evt_2','received','received_1','support@unmapped.example','2026-01-02','not-json','2026-01-02');

    CREATE TABLE agentsam_agent_mailboxes(
      id TEXT PRIMARY KEY,account_id TEXT,agent_id TEXT,domain_id TEXT,
      address TEXT,sender_name TEXT,status TEXT,created_by TEXT,
      created_at INTEGER,updated_at INTEGER,
      FOREIGN KEY(domain_id) REFERENCES domains(id)
    );
    INSERT INTO agentsam_agent_mailboxes VALUES
      ('amb_1','acct_owner','asp_agent','dom_1','assistant@example.com',
       'Agent Assistant','pending_routing','actor_owner',200,200);

    CREATE TABLE agentsam_webhooks(
      id TEXT PRIMARY KEY,account_id TEXT,workspace_id TEXT,provider TEXT,
      provider_webhook_id TEXT,provider_resource_id TEXT,endpoint_url TEXT,
      events_json TEXT,connection_ref TEXT,secret_ref TEXT,status TEXT,
      signature_header TEXT,signature_algorithm TEXT,last_verified_at_unix INTEGER,
      last_event_at_unix INTEGER,last_error_code TEXT,last_error_message TEXT,
      metadata_json TEXT,created_at_unix INTEGER,updated_at_unix INTEGER
    );
    INSERT INTO agentsam_webhooks VALUES
      ('wh_1','acct_owner',NULL,'github','gh_1',NULL,'https://example.com/hooks',
       '["push"]',NULL,NULL,'active','X-Hub-Signature-256','sha256',
       NULL,NULL,NULL,NULL,'{"direction":"inbound"}',100,100);

    CREATE TABLE agentsam_webhook_events(
      id TEXT PRIMARY KEY,tenant_id TEXT,workspace_id TEXT,endpoint_id TEXT,
      provider TEXT,event_type TEXT,event_id TEXT,status TEXT,signature_valid INTEGER,
      workflow_run_id TEXT,metadata_json TEXT,processing_error TEXT,
      received_at_unix INTEGER,processed_at_unix INTEGER,account_id TEXT,user_id TEXT,
      webhook_id TEXT,provider_event_id TEXT,provider_object_id TEXT,dedupe_key TEXT,
      attempt_count INTEGER DEFAULT 1,payload_json TEXT,headers_json TEXT,
      error_code TEXT,error_message TEXT,provider_created_at_unix INTEGER,
      payload_expires_at_unix INTEGER,expires_at_unix INTEGER
    );
    INSERT INTO agentsam_webhook_events(id,tenant_id,provider,event_type,event_id,status,received_at_unix,account_id,webhook_id,dedupe_key)
      VALUES
      ('wev_1','unassigned','github','push','delivery_1','processed',100,NULL,'wh_1',NULL),
      ('wev_2','tenant_sam_primeaux','cloudflare','failed','event_2','failed',101,NULL,NULL,NULL);

    CREATE TABLE agentsam_webhook_weekly(
      id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL DEFAULT '',
      endpoint_id TEXT NOT NULL DEFAULT '__unknown__',provider TEXT NOT NULL,
      event_type TEXT NOT NULL,week_start_unix INTEGER NOT NULL,
      total_received INTEGER NOT NULL DEFAULT 0,total_processed INTEGER NOT NULL DEFAULT 0,
      total_failed INTEGER NOT NULL DEFAULT 0,total_input_tokens INTEGER NOT NULL DEFAULT 0,
      total_output_tokens INTEGER NOT NULL DEFAULT 0,total_cost_usd REAL NOT NULL DEFAULT 0,
      last_processed_unix INTEGER,metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE(tenant_id,workspace_id,endpoint_id,provider,event_type,week_start_unix)
    );
    INSERT INTO agentsam_webhook_weekly(id,tenant_id,endpoint_id,provider,event_type,week_start_unix)
      VALUES ('whr_1','tenant_sam_primeaux','wh_1','github','push',100),
             ('whr_2','tenant_sam_primeaux','__unknown__','github','push',100);

    CREATE TABLE webhook_endpoints(
      id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL DEFAULT 'tenant_sam_primeaux',
      name TEXT NOT NULL,slug TEXT NOT NULL UNIQUE,source TEXT NOT NULL,
      description TEXT,endpoint_path TEXT NOT NULL,secret_hash TEXT,
      signature_header TEXT DEFAULT 'X-Hub-Signature-256',signature_algo TEXT DEFAULT 'sha256',
      is_active INTEGER DEFAULT 1,allowed_events TEXT,last_received_at TEXT,
      total_received INTEGER DEFAULT 0,total_processed INTEGER DEFAULT 0,total_failed INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO webhook_endpoints(id,tenant_id,name,slug,source,endpoint_path)
      VALUES ('whe_1','tenant_sam_primeaux','Legacy webhook','legacy-hook','custom','/api/webhooks/legacy');
  `);
  return db;
}

test('1474 preserves legacy mail history, creates canonical records and keeps unresolved ownership explicit', () => {
  const db = fixture();
  db.exec(readFileSync(migrationUrl, 'utf8'));

  const providers = db.prepare(
    "SELECT provider,account_id,verification_status,can_send,can_receive FROM email_domain_providers ORDER BY provider,domain_id",
  ).all();
  assert.equal(providers.filter(row => row.provider === 'cloudflare').length, 3);
  assert.equal(providers.filter(row => row.provider === 'cloudflare' && row.account_id === null).length, 2);
  assert.equal(providers.find(row => row.provider === 'resend' && row.account_id === 'acct_owner').verification_status, 'verified');

  const sender = db.prepare(
    "SELECT id,account_id,address,address_type,route_kind,email_domain_provider_id,route_config_json FROM email_addresses WHERE id='sender_1'",
  ).get();
  assert.equal(sender.account_id, 'acct_owner');
  assert.equal(sender.address_type, 'sender');
  assert.equal(sender.route_kind, 'forward');
  const route = JSON.parse(sender.route_config_json);
  assert.equal(route.email_routing.length, 2);
  assert.equal(route.email_routing_rules.length, 1);

  const unmapped = db.prepare(
    "SELECT account_id FROM email_addresses WHERE id='sender_3'",
  ).get();
  assert.equal(unmapped.account_id, null);
  assert.ok(db.prepare("SELECT id FROM email_addresses WHERE address='orphan@example.com'").get());

  const mailbox = db.prepare(
    "SELECT account_id,agent_id,address,status,route_kind FROM email_addresses WHERE id='amb_1'",
  ).get();
  assert.deepEqual(
    [mailbox.account_id,mailbox.agent_id,mailbox.address,mailbox.status,mailbox.route_kind],
    ['acct_owner','asp_agent','assistant@example.com','pending','agent'],
  );

  const messages = db.prepare(
    "SELECT id,account_id,direction,provider,email_address_id,connection_id,external_message_id,has_attachments,thread_id FROM email_logs ORDER BY id",
  ).all();
  assert.equal(messages.find(row => row.id === 'msg_1').account_id, 'acct_owner');
  assert.equal(messages.find(row => row.id === 'msg_1').direction, 'outbound');
  assert.equal(messages.find(row => row.id === 'msg_1').email_address_id, 'sender_1');
  assert.equal(messages.find(row => row.id === 'msg_1').has_attachments, 1);
  assert.equal(messages.find(row => row.id === 'msg_1').thread_id, 'thr_1');
  assert.equal(messages.find(row => row.id === 'msg_2').direction, 'inbound');
  assert.equal(messages.find(row => row.id === 'msg_3').account_id, null);

  const attachments = db.prepare(
    "SELECT id,email_id,legacy_email_id,storage_key FROM email_attachments ORDER BY id",
  ).all();
  assert.deepEqual(attachments.map(row => [row.id,row.email_id,row.legacy_email_id,row.storage_key]), [
    ['att_1','msg_1','msg_1','mail/one.pdf'],
    ['att_2',null,'received_1','mail/orphan.pdf'],
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM email_attachments__legacy_1474').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM email_labels').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM email_threads').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM email_events').get().n, 2);

  const event = db.prepare("SELECT account_id,dedupe_key FROM agentsam_webhook_events WHERE id='wev_1'").get();
  assert.deepEqual([event.account_id,event.dedupe_key], ['acct_owner','legacy-row:wev_1']);
  assert.equal(db.prepare("SELECT account_id FROM agentsam_webhook_events WHERE id='wev_2'").get().account_id, null);
  assert.equal(db.prepare("SELECT account_id FROM agentsam_webhook_weekly WHERE id='whr_1'").get().account_id, 'acct_owner');
  assert.equal(db.prepare("SELECT account_id FROM agentsam_webhook_weekly WHERE id='whr_2'").get().account_id, null);
  assert.equal(db.prepare("SELECT account_id FROM webhook_endpoints WHERE id='whe_1'").get().account_id, null);
  assert.equal(db.prepare("SELECT direction FROM agentsam_webhooks WHERE id='wh_1'").get().direction, 'inbound');

  const tables = new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table'",
  ).all().map(row => row.name));
  for (const retained of [
    'domains','resend_emails','email_routing','email_routing_rules',
    'agentsam_agent_mailboxes','received_emails','email_attachments__legacy_1474',
    'email_labels__legacy_1474','email_threads__legacy_1474','email_events__legacy_1474',
    'agentsam_webhook_events','webhook_endpoints','agentsam_webhook_deliveries',
    'agentsam_webhook_delivery_attempts','agentsam_communications_migration_audit',
  ]) assert.equal(tables.has(retained), true, retained);

  assert.ok(db.prepare(
    "SELECT id FROM agentsam_communications_migration_conflicts WHERE reason='case_insensitive_duplicate_address'",
  ).get());
  assert.throws(() => db.prepare(
    "INSERT INTO email_addresses(id,account_id,address,local_part,domain) VALUES ('new_dup','acct_owner','AGENT@example.com','AGENT','example.com')",
  ).run(), /email_address_conflict/);

  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});
