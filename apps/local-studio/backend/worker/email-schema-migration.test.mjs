import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const migrationUrl = new URL('../migrations/1437_provider_neutral_mail_core.sql', import.meta.url);

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT);
    INSERT INTO accounts VALUES ('au_owner','active');

    CREATE TABLE account_cloudflare_resources(account_id TEXT,resource_type TEXT,resource_id TEXT);
    INSERT INTO account_cloudflare_resources VALUES ('au_owner','zone','zone_1');

    CREATE TABLE agentsam_subagent_profile(id TEXT PRIMARY KEY);

    CREATE TABLE domains(
      id TEXT PRIMARY KEY,tenant_id TEXT,project_id INTEGER,client_id TEXT,
      domain_name TEXT NOT NULL,zone_id TEXT NOT NULL,account_id TEXT NOT NULL,
      status TEXT,cloudflare_plan TEXT,notes TEXT,created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,resend_verified INTEGER,resend_region TEXT,
      resend_added_at TEXT,can_send INTEGER,can_receive INTEGER,
      UNIQUE(domain_name)
    );
    INSERT INTO domains VALUES (
      'dom_1','tenant_1',NULL,NULL,'example.com','zone_1','cf_acct_1',
      'active',NULL,NULL,100,100,1,'us-east-1','2026-01-01',1,1
    );
    INSERT INTO domains VALUES (
      'dom_2','tenant_2',NULL,NULL,'unmapped.example','zone_2','cf_acct_1',
      'active',NULL,NULL,100,100,0,NULL,NULL,0,0
    );

    CREATE TABLE resend_emails(
      id TEXT PRIMARY KEY,address TEXT UNIQUE NOT NULL,local_part TEXT NOT NULL,
      domain TEXT NOT NULL,display_name TEXT,label TEXT,purpose TEXT,
      destination_type TEXT,forwards_to TEXT,resend_domain_verified INTEGER,
      resend_region TEXT,can_send INTEGER,can_receive INTEGER,is_worker_route INTEGER,
      worker_name TEXT,client_id TEXT,team_id TEXT,org_id TEXT,status TEXT,
      notes TEXT,created_at INTEGER,updated_at INTEGER,tenant_id TEXT
    );
    INSERT INTO resend_emails VALUES (
      'sender_1','agent@example.com','agent','example.com','Agent','Agent',
      'primary','email','["inbox@example.net"]',1,'us-east-1',1,1,0,NULL,
      NULL,NULL,NULL,'active',NULL,100,100,'tenant_1'
    );

    CREATE TABLE email_routing(
      id INTEGER PRIMARY KEY,from_email TEXT,to_emails TEXT,destination_type TEXT,
      resend_verified INTEGER,can_send INTEGER,status TEXT
    );
    INSERT INTO email_routing VALUES (
      1,'agent@example.com','["inbox@example.net"]','email',1,1,'active'
    );

    CREATE TABLE email_routing_rules(
      domain TEXT,custom_address TEXT,destination TEXT,action TEXT,status TEXT,
      created_at TEXT,PRIMARY KEY(domain,custom_address)
    );
    INSERT INTO email_routing_rules VALUES (
      'example.com','agent@example.com','inbox@example.net','email','active','2026-01-01'
    );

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
    ) VALUES (
      'msg_1','to@example.net','agent@example.com','Hello','sent',
      're_123','re_123','resend','au_owner','tenant_1'
    );

    CREATE TABLE email_attachments(
      id TEXT PRIMARY KEY,email_id TEXT,r2_key TEXT,filename TEXT,
      content_type TEXT,size INTEGER,created_at TEXT,
      FOREIGN KEY(email_id) REFERENCES received_emails(id)
    );
    CREATE TABLE email_labels(
      id TEXT PRIMARY KEY,email_id TEXT,label TEXT,created_at TEXT,
      FOREIGN KEY(email_id) REFERENCES received_emails(id)
    );
    CREATE TABLE email_threads(
      id TEXT PRIMARY KEY,last_email_id TEXT,
      FOREIGN KEY(last_email_id) REFERENCES received_emails(id)
    );
    CREATE TABLE email_events(
      id TEXT PRIMARY KEY,event_type TEXT,email_id TEXT,recipient TEXT,
      timestamp TEXT,metadata TEXT,created_at TEXT
    );
    CREATE TABLE agentsam_agent_mailboxes(
      id TEXT PRIMARY KEY,account_id TEXT,agent_id TEXT,domain_id TEXT,
      address TEXT,sender_name TEXT,status TEXT,created_by TEXT,
      created_at INTEGER,updated_at INTEGER,
      FOREIGN KEY(domain_id) REFERENCES domains(id)
    );
  `);
  return db;
}

test('1437 migrates provider-specific addresses and routing into account-owned mail records', () => {
  const db = fixture();
  db.exec(readFileSync(migrationUrl, 'utf8'));

  const domains = db.prepare(
    'SELECT id, cloudflare_account_id, account_id FROM domains ORDER BY id',
  ).all();
  assert.deepEqual(domains.map((row) => [row.id, row.cloudflare_account_id, row.account_id]), [
    ['dom_1', 'cf_acct_1', 'au_owner'],
    ['dom_2', 'cf_acct_1', null],
  ]);

  const provider = db.prepare(
    'SELECT provider, account_id, verification_status, can_send, can_receive FROM email_domain_providers',
  ).get();
  assert.deepEqual(
    [provider.provider, provider.account_id, provider.verification_status, provider.can_send, provider.can_receive],
    ['resend', 'au_owner', 'verified', 1, 1],
  );

  const address = db.prepare(
    'SELECT id, account_id, address, address_type, route_kind, email_domain_provider_id, route_config_json FROM email_addresses',
  ).get();
  assert.equal(address.id, 'sender_1');
  assert.equal(address.account_id, 'au_owner');
  assert.equal(address.address, 'agent@example.com');
  assert.equal(address.address_type, 'sender');
  assert.equal(address.route_kind, 'forward');
  assert.ok(address.email_domain_provider_id);
  const route = JSON.parse(address.route_config_json);
  assert.deepEqual(route.legacy_forwards_to, ['inbox@example.net']);
  assert.deepEqual(route.email_routing.to_emails, ['inbox@example.net']);
  assert.equal(route.email_routing_rule.destination, 'inbox@example.net');

  const message = db.prepare(
    'SELECT id, account_id, direction, provider, connection_id, email_address_id, external_message_id FROM email_logs',
  ).get();
  assert.deepEqual(
    [message.id, message.account_id, message.direction, message.provider, message.email_address_id, message.external_message_id],
    ['msg_1', 'au_owner', 'outbound', 'resend', 'sender_1', 're_123'],
  );
  assert.equal(message.connection_id, address.email_domain_provider_id);

  const tables = new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table'",
  ).all().map((row) => row.name));
  for (const retired of [
    'resend_emails', 'resend_emails__1437_legacy', 'email_routing',
    'email_routing_rules', 'agentsam_agent_mailboxes', 'received_emails',
  ]) assert.equal(tables.has(retired), false, retired);

  const logColumns = new Set(db.prepare('PRAGMA table_info(email_logs)').all().map((row) => row.name));
  assert.equal(logColumns.has('resend_id'), false);
  assert.equal(logColumns.has('account_id'), true);
  assert.equal(logColumns.has('agent_id'), true);
  assert.equal(logColumns.has('body_storage_key'), true);

  const labelForeignKeys = db.prepare('PRAGMA foreign_key_list(email_labels)').all();
  assert.ok(labelForeignKeys.some((row) => row.table === 'email_logs'));
  assert.ok(labelForeignKeys.every((row) => row.table !== 'received_emails'));
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});
