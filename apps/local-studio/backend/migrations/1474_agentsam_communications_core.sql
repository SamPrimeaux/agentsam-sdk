-- agentsam-engine: d1
-- 1474: Account-owned communications core, preserving the live legacy registries.
--
-- Production preflight (2026-12-15):
--   domains=21; resend_emails=27; email_logs=31; email_routing=15;
--   email_routing_rules=27; agentsam_agent_mailboxes=0.
--   email_attachments/email_labels/email_threads/email_events=0 and
--   received_emails is absent. 18 domains have exactly one account zone grant;
--   3 remain unresolved. 20 sender addresses have an unambiguous owner; 7 do not.
--   All 31 email_logs rows map user_id -> accounts.id and have unique provider IDs.
--
-- This migration deliberately does NOT apply deferred/1437. It does not drop
-- the legacy sender/routing/mailbox registries or discard history. Legacy
-- tables are copied to *_legacy_1474 backups before canonical replacements.
-- The old domains.account_id remains the Cloudflare account ID; application
-- ownership is derived only from account_cloudflare_resources and stored on
-- the provider/address records.

-- Legacy tables were created outside the repo migration chain. Keep the
-- migration runnable on a clean D1 as well as the existing production schema.
CREATE TABLE IF NOT EXISTS domains (
  id TEXT PRIMARY KEY, tenant_id TEXT, project_id INTEGER, client_id TEXT,
  domain_name TEXT NOT NULL, zone_id TEXT NOT NULL, account_id TEXT,
  status TEXT, cloudflare_plan TEXT, notes TEXT, created_at INTEGER,
  updated_at INTEGER, resend_verified INTEGER, resend_region TEXT,
  resend_added_at TEXT, can_send INTEGER, can_receive INTEGER,
  UNIQUE(domain_name)
);
CREATE TABLE IF NOT EXISTS resend_emails (
  id TEXT PRIMARY KEY, address TEXT NOT NULL, local_part TEXT NOT NULL,
  domain TEXT NOT NULL, display_name TEXT, label TEXT, purpose TEXT,
  destination_type TEXT, forwards_to TEXT, resend_domain_verified INTEGER,
  resend_region TEXT, can_send INTEGER, can_receive INTEGER,
  is_worker_route INTEGER, worker_name TEXT, client_id TEXT, team_id TEXT,
  org_id TEXT, status TEXT, notes TEXT, created_at INTEGER, updated_at INTEGER,
  tenant_id TEXT
);
CREATE TABLE IF NOT EXISTS email_routing (
  id INTEGER PRIMARY KEY, from_email TEXT, to_emails TEXT, created_at TEXT,
  updated_at TEXT, status TEXT, destination_type TEXT, resend_verified INTEGER,
  can_send INTEGER, domain TEXT, notes TEXT
);
CREATE TABLE IF NOT EXISTS email_routing_rules (
  domain TEXT, custom_address TEXT, destination TEXT, action TEXT,
  status TEXT, created_at TEXT, PRIMARY KEY(domain, custom_address)
);
CREATE TABLE IF NOT EXISTS professional_emails (id TEXT PRIMARY KEY, email TEXT);
CREATE TABLE IF NOT EXISTS agentsam_agent_mailboxes (
  id TEXT PRIMARY KEY, account_id TEXT, agent_id TEXT, domain_id TEXT,
  address TEXT, sender_name TEXT, status TEXT, created_by TEXT,
  created_at INTEGER, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS email_logs (
  id TEXT PRIMARY KEY, to_email TEXT NOT NULL, from_email TEXT NOT NULL,
  subject TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'sent',
  resend_id TEXT UNIQUE, html_content TEXT, text_content TEXT, metadata TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  from_address TEXT, to_address TEXT, user_id TEXT, tenant_id TEXT,
  external_message_id TEXT, provider TEXT
);
CREATE TABLE IF NOT EXISTS email_attachments (
  id TEXT PRIMARY KEY, email_id TEXT, r2_key TEXT, filename TEXT,
  content_type TEXT, size INTEGER, created_at TEXT
);
CREATE TABLE IF NOT EXISTS email_labels (
  id TEXT PRIMARY KEY, email_id TEXT, label TEXT, created_at TEXT
);
CREATE TABLE IF NOT EXISTS email_threads (
  id TEXT PRIMARY KEY, subject TEXT, from_address TEXT, to_address TEXT,
  email_count INTEGER, last_email_id TEXT, last_email_date TEXT,
  created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS email_events (
  id TEXT PRIMARY KEY, event_type TEXT, email_id TEXT, recipient TEXT,
  timestamp TEXT, metadata TEXT, created_at TEXT
);

CREATE TABLE IF NOT EXISTS email_domain_providers (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_domain_ref TEXT,
  provider_connection_ref TEXT,
  region TEXT,
  verification_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (verification_status IN ('unknown','pending','verified','failed')),
  can_send INTEGER NOT NULL DEFAULT 0 CHECK (can_send IN (0,1)),
  can_receive INTEGER NOT NULL DEFAULT 0 CHECK (can_receive IN (0,1)),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','paused','deprecated')),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(domain_id, provider)
);

-- Exactly-one active account grant is the only source of application ownership.
WITH domain_owners AS (
  SELECT d.id, MIN(a.id) AS account_id, COUNT(DISTINCT a.id) AS owner_count
  FROM domains d
  LEFT JOIN account_cloudflare_resources r
    ON r.resource_type='zone' AND r.resource_id=d.zone_id
  LEFT JOIN accounts a ON a.id=r.account_id AND a.status='active'
  GROUP BY d.id
)
INSERT OR IGNORE INTO email_domain_providers (
  id, account_id, domain_id, provider, provider_domain_ref,
  verification_status, can_send, can_receive, status, metadata_json
)
SELECT
  'edp_cf_' || lower(hex(randomblob(16))),
  CASE WHEN o.owner_count=1 THEN o.account_id ELSE NULL END,
  d.id, 'cloudflare', d.zone_id, 'unknown', 0, 0,
  CASE WHEN COALESCE(d.status,'active')='active' THEN 'active' ELSE 'paused' END,
  json_object(
    'migration_source','domains',
    'legacy_cloudflare_account_id',d.account_id,
    'zone_id',d.zone_id,
    'verification_requires_provider_probe',true
  )
FROM domains d
JOIN domain_owners o ON o.id=d.id
WHERE COALESCE(d.zone_id,'')<>'';

WITH domain_owners AS (
  SELECT d.id, MIN(a.id) AS account_id, COUNT(DISTINCT a.id) AS owner_count
  FROM domains d
  LEFT JOIN account_cloudflare_resources r
    ON r.resource_type='zone' AND r.resource_id=d.zone_id
  LEFT JOIN accounts a ON a.id=r.account_id AND a.status='active'
  GROUP BY d.id
)
INSERT OR IGNORE INTO email_domain_providers (
  id, account_id, domain_id, provider, provider_domain_ref, region,
  verification_status, can_send, can_receive, status, metadata_json
)
SELECT
  'edp_rs_' || lower(hex(randomblob(16))),
  CASE WHEN o.owner_count=1 THEN o.account_id ELSE NULL END,
  d.id, 'resend', d.domain_name,
  COALESCE(NULLIF(d.resend_region,''),(
    SELECT NULLIF(s.resend_region,'') FROM resend_emails s
    WHERE lower(s.domain)=lower(d.domain_name)
    ORDER BY s.updated_at DESC LIMIT 1
  )),
  CASE
    WHEN COALESCE(d.resend_verified,0)=1 OR COALESCE((
      SELECT MAX(COALESCE(s.resend_domain_verified,0))
      FROM resend_emails s WHERE lower(s.domain)=lower(d.domain_name)
    ),0)=1 THEN 'verified'
    WHEN EXISTS(SELECT 1 FROM resend_emails s WHERE lower(s.domain)=lower(d.domain_name))
      THEN 'pending'
    ELSE 'unknown'
  END,
  MAX(COALESCE(d.can_send,0),COALESCE((
    SELECT MAX(COALESCE(s.can_send,0)) FROM resend_emails s
    WHERE lower(s.domain)=lower(d.domain_name)
  ),0)),
  MAX(COALESCE(d.can_receive,0),COALESCE((
    SELECT MAX(COALESCE(s.can_receive,0)) FROM resend_emails s
    WHERE lower(s.domain)=lower(d.domain_name)
  ),0)),
  CASE WHEN COALESCE(d.status,'active')='active' THEN 'active' ELSE 'paused' END,
  json_object(
    'migration_source','domains_and_resend_emails',
    'legacy_resend_added_at',d.resend_added_at
  )
FROM domains d
JOIN domain_owners o ON o.id=d.id
WHERE EXISTS(SELECT 1 FROM resend_emails s WHERE lower(s.domain)=lower(d.domain_name))
   OR COALESCE(d.resend_verified,0)=1
   OR COALESCE(d.can_send,0)=1
   OR COALESCE(d.can_receive,0)=1;

CREATE INDEX IF NOT EXISTS idx_email_domain_providers_account
  ON email_domain_providers(account_id,status,provider);
CREATE INDEX IF NOT EXISTS idx_email_domain_providers_domain
  ON email_domain_providers(domain_id,status);

CREATE TABLE IF NOT EXISTS email_addresses (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  agent_id TEXT REFERENCES agentsam_subagent_profile(id) ON DELETE SET NULL,
  domain_id TEXT REFERENCES domains(id) ON DELETE SET NULL,
  email_domain_provider_id TEXT REFERENCES email_domain_providers(id) ON DELETE SET NULL,
  provider TEXT,
  provider_connection_ref TEXT,
  address TEXT NOT NULL,
  local_part TEXT NOT NULL,
  domain TEXT NOT NULL,
  display_name TEXT,
  label TEXT,
  purpose TEXT,
  address_type TEXT NOT NULL DEFAULT 'sender'
    CHECK (address_type IN ('sender','mailbox','alias','route','system')),
  route_kind TEXT NOT NULL DEFAULT 'none'
    CHECK (route_kind IN ('none','forward','worker','agent')),
  route_config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(route_config_json)),
  client_id TEXT,
  team_id TEXT,
  org_id TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('pending','active','paused','deprecated')),
  notes TEXT,
  legacy_tenant_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Preserve every Resend sender, including addresses whose domain ownership
-- cannot be proven. All matching routing rows are stored as arrays.
WITH domain_owners AS (
  SELECT d.id, MIN(a.id) AS account_id, COUNT(DISTINCT a.id) AS owner_count
  FROM domains d
  LEFT JOIN account_cloudflare_resources r
    ON r.resource_type='zone' AND r.resource_id=d.zone_id
  LEFT JOIN accounts a ON a.id=r.account_id AND a.status='active'
  GROUP BY d.id
)
INSERT INTO email_addresses (
  id,account_id,domain_id,email_domain_provider_id,address,local_part,domain,
  display_name,label,purpose,address_type,route_kind,route_config_json,
  client_id,team_id,org_id,status,notes,legacy_tenant_id,created_at,updated_at
)
SELECT
  s.id,
  CASE WHEN o.owner_count=1 THEN o.account_id ELSE NULL END,
  d.id,edp.id,s.address,s.local_part,s.domain,s.display_name,s.label,s.purpose,
  CASE WHEN COALESCE(s.is_worker_route,0)=1 OR lower(COALESCE(s.destination_type,''))='worker'
    OR EXISTS(SELECT 1 FROM email_routing_rules rr
      WHERE lower(rr.custom_address)=lower(s.address) AND lower(rr.action)='worker')
    THEN 'route' ELSE 'sender' END,
  CASE
    WHEN COALESCE(s.is_worker_route,0)=1 OR lower(COALESCE(s.destination_type,''))='worker'
      OR EXISTS(SELECT 1 FROM email_routing_rules rr
        WHERE lower(rr.custom_address)=lower(s.address) AND lower(rr.action)='worker')
      THEN 'worker'
    WHEN COALESCE(s.forwards_to,'')<>'' OR EXISTS(
      SELECT 1 FROM email_routing r WHERE lower(r.from_email)=lower(s.address)
    ) OR EXISTS(
      SELECT 1 FROM email_routing_rules rr WHERE lower(rr.custom_address)=lower(s.address)
    ) THEN 'forward'
    ELSE 'none'
  END,
  json_object(
    'legacy_forwards_to',CASE
      WHEN s.forwards_to IS NOT NULL AND json_valid(s.forwards_to) THEN json(s.forwards_to)
      ELSE s.forwards_to END,
    'legacy_destination_type',s.destination_type,
    'legacy_is_worker_route',COALESCE(s.is_worker_route,0),
    'legacy_worker_name',s.worker_name,
    'email_routing',COALESCE(json((
      SELECT json_group_array(json_object(
        'to_emails',CASE WHEN json_valid(r.to_emails) THEN json(r.to_emails) ELSE r.to_emails END,
        'destination_type',r.destination_type,'status',r.status,'domain',r.domain,'notes',r.notes
      )) FROM email_routing r WHERE lower(r.from_email)=lower(s.address)
    )),json('[]')),
    'email_routing_rules',COALESCE(json((
      SELECT json_group_array(json_object(
        'domain',rr.domain,'destination',rr.destination,'action',rr.action,
        'status',rr.status,'created_at',rr.created_at
      )) FROM email_routing_rules rr WHERE lower(rr.custom_address)=lower(s.address)
    )),json('[]')),
    'migration_source','resend_emails'
  ),
  s.client_id,s.team_id,s.org_id,
  CASE WHEN s.status IN ('pending','active','paused','deprecated') THEN s.status
    WHEN s.status IN ('pending_routing','pending_verification') THEN 'pending'
    ELSE 'active' END,
  s.notes,s.tenant_id,COALESCE(s.created_at,unixepoch()),COALESCE(s.updated_at,unixepoch())
FROM resend_emails s
LEFT JOIN domains d ON lower(d.domain_name)=lower(s.domain)
LEFT JOIN domain_owners o ON o.id=d.id
LEFT JOIN email_domain_providers edp ON edp.domain_id=d.id AND edp.provider='resend';

-- Routing rows without a sender-registry row become first-class route addresses.
WITH legacy_routes AS (
  SELECT lower(trim(from_email)) AS address
  FROM email_routing
  WHERE instr(trim(COALESCE(from_email,'')),'@')>1
  UNION
  SELECT CASE WHEN instr(trim(COALESCE(custom_address,'')),'@')>0
    THEN lower(trim(custom_address))
    ELSE lower(trim(custom_address) || '@' || trim(COALESCE(domain,''))) END
  FROM email_routing_rules
  WHERE trim(COALESCE(custom_address,''))<>'' AND trim(COALESCE(domain,''))<>''
)
INSERT INTO email_addresses (
  id,account_id,domain_id,email_domain_provider_id,address,local_part,domain,
  label,purpose,address_type,route_kind,route_config_json,status,legacy_tenant_id
)
SELECT
  'eaddr_route_' || lower(hex(randomblob(16))),
  CASE WHEN owner.owner_count=1 THEN owner.account_id ELSE NULL END,
  d.id,COALESCE(cf.id,rs.id),r.address,
  substr(r.address,1,instr(r.address,'@')-1),
  substr(r.address,instr(r.address,'@')+1),
  'Legacy route','legacy_routing','route',
  CASE WHEN EXISTS(
    SELECT 1 FROM email_routing_rules rr
    WHERE lower(CASE WHEN instr(trim(rr.custom_address),'@')>0 THEN trim(rr.custom_address)
      ELSE trim(rr.custom_address)||'@'||trim(rr.domain) END)=r.address
      AND lower(COALESCE(rr.action,''))='worker'
  ) THEN 'worker' ELSE 'forward' END,
  json_object(
    'email_routing',COALESCE(json((
      SELECT json_group_array(json_object(
        'to_emails',CASE WHEN json_valid(x.to_emails) THEN json(x.to_emails) ELSE x.to_emails END,
        'destination_type',x.destination_type,'status',x.status,'domain',x.domain,'notes',x.notes
      )) FROM email_routing x WHERE lower(x.from_email)=r.address
    )),json('[]')),
    'email_routing_rules',COALESCE(json((
      SELECT json_group_array(json_object(
        'domain',rr.domain,'destination',rr.destination,'action',rr.action,
        'status',rr.status,'created_at',rr.created_at
      )) FROM email_routing_rules rr
      WHERE lower(CASE WHEN instr(trim(rr.custom_address),'@')>0 THEN trim(rr.custom_address)
        ELSE trim(rr.custom_address)||'@'||trim(rr.domain) END)=r.address
    )),json('[]')),
    'migration_source','unmatched_legacy_routing_registry'
  ),
  CASE WHEN EXISTS(SELECT 1 FROM email_routing x WHERE lower(x.from_email)=r.address AND x.status='active')
    OR EXISTS(SELECT 1 FROM email_routing_rules rr
      WHERE lower(CASE WHEN instr(trim(rr.custom_address),'@')>0 THEN trim(rr.custom_address)
        ELSE trim(rr.custom_address)||'@'||trim(rr.domain) END)=r.address AND rr.status='active')
    THEN 'active' ELSE 'paused' END,
  d.tenant_id
FROM legacy_routes r
LEFT JOIN domains d ON lower(d.domain_name)=substr(r.address,instr(r.address,'@')+1)
LEFT JOIN (
  SELECT d.id,MIN(a.id) AS account_id,COUNT(DISTINCT a.id) AS owner_count
  FROM domains d
  LEFT JOIN account_cloudflare_resources cr ON cr.resource_type='zone' AND cr.resource_id=d.zone_id
  LEFT JOIN accounts a ON a.id=cr.account_id AND a.status='active'
  GROUP BY d.id
) owner ON owner.id=d.id
LEFT JOIN email_domain_providers cf ON cf.domain_id=d.id AND cf.provider='cloudflare'
LEFT JOIN email_domain_providers rs ON rs.domain_id=d.id AND rs.provider='resend'
WHERE NOT EXISTS(SELECT 1 FROM email_addresses a WHERE lower(a.address)=r.address);

-- Agent reservations move to the same canonical address registry. Keep the
-- original table as a compatibility source; it is not dropped.
INSERT INTO email_addresses (
  id,account_id,agent_id,domain_id,email_domain_provider_id,address,local_part,domain,
  display_name,label,purpose,address_type,route_kind,route_config_json,status,created_at,updated_at
)
SELECT
  m.id,m.account_id,m.agent_id,m.domain_id,
  (SELECT p.id FROM email_domain_providers p WHERE p.domain_id=m.domain_id
    ORDER BY CASE p.provider WHEN 'resend' THEN 0 ELSE 1 END LIMIT 1),
  m.address,substr(m.address,1,instr(m.address,'@')-1),
  substr(m.address,instr(m.address,'@')+1),m.sender_name,'Agent mailbox','agent_mailbox',
  'mailbox','agent',
  json_object('migration_source','agentsam_agent_mailboxes','legacy_mailbox_id',m.id,
    'legacy_status',m.status,'created_by',m.created_by),
  CASE WHEN m.status IN ('active','paused','disconnected') THEN
    CASE WHEN m.status='disconnected' THEN 'deprecated' ELSE m.status END
    ELSE 'pending' END,
  COALESCE(m.created_at,unixepoch()),COALESCE(m.updated_at,unixepoch())
FROM agentsam_agent_mailboxes m
WHERE trim(COALESCE(m.address,''))<>'@';

-- Replace the old tables with FK-correct canonical tables, but retain every
-- legacy row in a no-FK backup table. Unmatched references remain explicit.
CREATE TABLE email_attachments__legacy_1474 (
  id TEXT PRIMARY KEY,email_id TEXT,r2_key TEXT,filename TEXT,
  content_type TEXT,size INTEGER,created_at TEXT
);
INSERT INTO email_attachments__legacy_1474 SELECT id,email_id,r2_key,filename,content_type,size,created_at FROM email_attachments;
DROP TABLE IF EXISTS email_attachments;

CREATE TABLE email_labels__legacy_1474 (
  id TEXT PRIMARY KEY,email_id TEXT,label TEXT,created_at TEXT
);
INSERT INTO email_labels__legacy_1474 SELECT id,email_id,label,created_at FROM email_labels;
DROP TABLE IF EXISTS email_labels;

CREATE TABLE email_threads__legacy_1474 (
  id TEXT PRIMARY KEY,subject TEXT,from_address TEXT,to_address TEXT,
  email_count INTEGER,last_email_id TEXT,last_email_date TEXT,created_at TEXT,updated_at TEXT
);
INSERT INTO email_threads__legacy_1474
  SELECT id,subject,from_address,to_address,email_count,last_email_id,last_email_date,created_at,updated_at
  FROM email_threads;
DROP TABLE IF EXISTS email_threads;

CREATE TABLE email_events__legacy_1474 (
  id TEXT PRIMARY KEY,event_type TEXT,email_id TEXT,recipient TEXT,
  timestamp TEXT,metadata TEXT,created_at TEXT
);
INSERT INTO email_events__legacy_1474
  SELECT id,event_type,email_id,recipient,timestamp,metadata,created_at FROM email_events;
DROP TABLE IF EXISTS email_events;

CREATE TABLE email_threads (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  provider TEXT,
  connection_id TEXT,
  external_thread_id TEXT,
  subject TEXT,
  participants_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(participants_json)),
  last_message_id TEXT REFERENCES email_logs(id) ON DELETE SET NULL,
  last_message_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE email_events (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  email_id TEXT REFERENCES email_logs(id) ON DELETE SET NULL,
  legacy_email_id TEXT,
  provider TEXT NOT NULL,
  external_event_id TEXT,
  event_type TEXT NOT NULL,
  recipient TEXT,
  occurred_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE email_attachments (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  email_id TEXT REFERENCES email_logs(id) ON DELETE SET NULL,
  legacy_email_id TEXT,
  provider TEXT,
  provider_attachment_id TEXT,
  storage_key TEXT,
  filename TEXT NOT NULL DEFAULT 'attachment',
  content_type TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  checksum TEXT,
  content_id TEXT,
  disposition TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE email_labels (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  email_id TEXT REFERENCES email_logs(id) ON DELETE SET NULL,
  legacy_email_id TEXT,
  label TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','provider','system')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE agentsam_email_ingress_quarantine (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  recipient TEXT,
  sender TEXT,
  external_message_id TEXT,
  raw_storage_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  resolved_at_unix INTEGER,
  resolved_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  resolved_email_address_id TEXT REFERENCES email_addresses(id) ON DELETE SET NULL
);
CREATE INDEX idx_agentsam_email_ingress_quarantine_created
  ON agentsam_email_ingress_quarantine(created_at_unix,provider,reason);

CREATE TABLE IF NOT EXISTS agentsam_email_sync_state (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email_address_id TEXT NOT NULL REFERENCES email_addresses(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('google_gmail')),
  oauth_owner_user_id TEXT NOT NULL,
  sync_mode TEXT NOT NULL DEFAULT 'full' CHECK (sync_mode IN ('full','history')),
  history_id TEXT,
  history_page_token TEXT,
  full_page_token TEXT,
  next_sync_at_unix INTEGER NOT NULL DEFAULT 0,
  last_sync_at_unix INTEGER,
  last_error_code TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(account_id,email_address_id,provider)
);
CREATE INDEX idx_agentsam_email_sync_due
  ON agentsam_email_sync_state(provider,next_sync_at_unix,account_id);


-- Existing email_logs is extended in place. Legacy columns (including resend_id,
-- user_id and tenant_id) remain for compatibility with deployed readers/writers.
ALTER TABLE email_logs ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE email_logs ADD COLUMN direction TEXT NOT NULL DEFAULT 'outbound'
  CHECK (direction IN ('inbound','outbound'));
ALTER TABLE email_logs ADD COLUMN connection_id TEXT REFERENCES email_domain_providers(id) ON DELETE SET NULL;
ALTER TABLE email_logs ADD COLUMN email_address_id TEXT REFERENCES email_addresses(id) ON DELETE SET NULL;
ALTER TABLE email_logs ADD COLUMN agent_id TEXT REFERENCES agentsam_subagent_profile(id) ON DELETE SET NULL;
ALTER TABLE email_logs ADD COLUMN thread_id TEXT REFERENCES email_threads(id) ON DELETE SET NULL;
ALTER TABLE email_logs ADD COLUMN body_storage_key TEXT;
ALTER TABLE email_logs ADD COLUMN is_read INTEGER NOT NULL DEFAULT 1 CHECK (is_read IN (0,1));
ALTER TABLE email_logs ADD COLUMN is_starred INTEGER NOT NULL DEFAULT 0 CHECK (is_starred IN (0,1));
ALTER TABLE email_logs ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0,1));
ALTER TABLE email_logs ADD COLUMN category TEXT NOT NULL DEFAULT 'primary';
ALTER TABLE email_logs ADD COLUMN has_attachments INTEGER NOT NULL DEFAULT 0 CHECK (has_attachments IN (0,1));

UPDATE email_logs
SET
  account_id=CASE WHEN EXISTS(SELECT 1 FROM accounts a WHERE a.id=email_logs.user_id)
    THEN email_logs.user_id ELSE NULL END,
  direction=CASE WHEN lower(COALESCE(status,'')) IN ('received','inbound')
    THEN 'inbound' ELSE 'outbound' END,
  external_message_id=COALESCE(NULLIF(external_message_id,''),NULLIF(resend_id,'')),
  email_address_id=(
    SELECT ea.id FROM email_addresses ea
    WHERE lower(ea.address)=lower(COALESCE(NULLIF(email_logs.from_email,''),NULLIF(email_logs.from_address,'')))
      AND ea.account_id=email_logs.user_id
    ORDER BY ea.created_at LIMIT 1
  ),
  connection_id=(
    SELECT ea.email_domain_provider_id FROM email_addresses ea
    WHERE lower(ea.address)=lower(COALESCE(NULLIF(email_logs.from_email,''),NULLIF(email_logs.from_address,'')))
      AND ea.account_id=email_logs.user_id
    ORDER BY ea.created_at LIMIT 1
  );

-- Preserve legacy conversation rows; link them when the referenced message is
-- already present in email_logs. Keep the original legacy ID even when unmatched.
INSERT INTO email_threads (
  id,account_id,provider,connection_id,subject,participants_json,
  last_message_id,last_message_at,metadata_json,created_at,updated_at
)
SELECT
  t.id,l.account_id,l.provider,l.connection_id,t.subject,
  json_array(t.from_address,t.to_address),
  l.id,t.last_email_date,
  json_object('legacy_email_count',t.email_count,'legacy_last_email_id',t.last_email_id),
  COALESCE(t.created_at,datetime('now')),COALESCE(t.updated_at,datetime('now'))
FROM email_threads__legacy_1474 t
LEFT JOIN email_logs l ON l.id=t.last_email_id;

UPDATE email_logs
SET thread_id=(SELECT t.id FROM email_threads t WHERE t.last_message_id=email_logs.id LIMIT 1)
WHERE EXISTS(SELECT 1 FROM email_threads t WHERE t.last_message_id=email_logs.id);

INSERT INTO email_events (
  id,account_id,email_id,legacy_email_id,provider,event_type,recipient,occurred_at,metadata_json,created_at
)
SELECT
  e.id,l.account_id,l.id,e.email_id,COALESCE(l.provider,'legacy'),
  COALESCE(e.event_type,'legacy.event'),e.recipient,e.timestamp,
  CASE WHEN json_valid(e.metadata) THEN e.metadata ELSE json_object('legacy_metadata',e.metadata) END,
  COALESCE(e.created_at,datetime('now'))
FROM email_events__legacy_1474 e
LEFT JOIN email_logs l ON l.id=e.email_id;

INSERT INTO email_attachments (
  id,account_id,email_id,legacy_email_id,provider,storage_key,filename,
  content_type,size,metadata_json,created_at
)
SELECT
  a.id,l.account_id,l.id,a.email_id,l.provider,a.r2_key,
  COALESCE(NULLIF(a.filename,''),'attachment'),a.content_type,COALESCE(a.size,0),
  json_object('migration_source','email_attachments','legacy_email_id',a.email_id),
  COALESCE(a.created_at,datetime('now'))
FROM email_attachments__legacy_1474 a
LEFT JOIN email_logs l ON l.id=a.email_id;

INSERT INTO email_labels (
  id,account_id,email_id,legacy_email_id,label,source,created_at
)
SELECT
  l.id,m.account_id,m.id,l.email_id,COALESCE(NULLIF(l.label,''),'legacy'),
  'user',COALESCE(l.created_at,datetime('now'))
FROM email_labels__legacy_1474 l
LEFT JOIN email_logs m ON m.id=l.email_id;

UPDATE email_logs
SET has_attachments=1
WHERE EXISTS(SELECT 1 FROM email_attachments a WHERE a.email_id=email_logs.id);

UPDATE email_addresses
SET provider=(SELECT p.provider FROM email_domain_providers p WHERE p.id=email_addresses.email_domain_provider_id)
WHERE provider IS NULL AND email_domain_provider_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_email_addresses_account_status
  ON email_addresses(account_id,status,address);
CREATE INDEX IF NOT EXISTS idx_email_addresses_account_provider
  ON email_addresses(account_id,provider,status);
CREATE INDEX IF NOT EXISTS idx_email_addresses_domain_status
  ON email_addresses(domain_id,status);
CREATE INDEX IF NOT EXISTS idx_email_addresses_agent
  ON email_addresses(account_id,agent_id,status);
CREATE INDEX IF NOT EXISTS idx_email_logs_account_direction_created
  ON email_logs(account_id,direction,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_logs_account_agent_created
  ON email_logs(account_id,agent_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_logs_account_address_created
  ON email_logs(account_id,email_address_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_logs_external_message
  ON email_logs(account_id,provider,external_message_id)
  WHERE external_message_id IS NOT NULL AND external_message_id<>'';
CREATE INDEX IF NOT EXISTS idx_email_threads_provider_external
  ON email_threads(account_id,provider,connection_id,external_thread_id)
  WHERE external_thread_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_threads_account_updated
  ON email_threads(account_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_events_provider_external
  ON email_events(provider,external_event_id)
  WHERE external_event_id IS NOT NULL AND external_event_id<>'';
CREATE INDEX IF NOT EXISTS idx_email_events_account_created
  ON email_events(account_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_attachments_message
  ON email_attachments(account_id,email_id);
CREATE INDEX IF NOT EXISTS idx_email_labels_account_label
  ON email_labels(account_id,label,created_at DESC);

-- Preserve duplicate legacy records and report conflicts instead of dropping
-- or silently choosing one. Triggers prevent new conflicting writes.
CREATE TABLE IF NOT EXISTS agentsam_communications_migration_conflicts (
  id TEXT PRIMARY KEY,
  migration_key TEXT NOT NULL,
  source_table TEXT NOT NULL,
  conflict_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  resolved_at_unix INTEGER
);
INSERT INTO agentsam_communications_migration_conflicts (
  id,migration_key,source_table,conflict_key,reason,metadata_json
)
SELECT
  'acmc_'||lower(hex(randomblob(12))),'1474','email_addresses',lower(address),
  'case_insensitive_duplicate_address',
  json_object('record_ids',json_group_array(id),'address_variants',json_group_array(address))
FROM email_addresses
GROUP BY lower(address)
HAVING COUNT(*)>1;
INSERT INTO agentsam_communications_migration_conflicts (
  id,migration_key,source_table,conflict_key,reason,metadata_json
)
SELECT
  'acmc_'||lower(hex(randomblob(12))),'1474','email_logs',lower(provider)||':'||external_message_id,
  'duplicate_provider_message_id',
  json_object('record_ids',json_group_array(id))
FROM email_logs
WHERE provider IS NOT NULL AND external_message_id IS NOT NULL AND external_message_id<>''
GROUP BY lower(provider),external_message_id
HAVING COUNT(*)>1;

CREATE TRIGGER IF NOT EXISTS trg_email_addresses_unique_insert
BEFORE INSERT ON email_addresses
WHEN EXISTS(SELECT 1 FROM email_addresses WHERE lower(address)=lower(NEW.address))
BEGIN SELECT RAISE(ABORT,'email_address_conflict'); END;
CREATE TRIGGER IF NOT EXISTS trg_email_addresses_unique_update
BEFORE UPDATE OF address ON email_addresses
WHEN EXISTS(SELECT 1 FROM email_addresses WHERE lower(address)=lower(NEW.address) AND id<>OLD.id)
BEGIN SELECT RAISE(ABORT,'email_address_conflict'); END;
CREATE TRIGGER IF NOT EXISTS trg_email_addresses_one_active_agent_insert
BEFORE INSERT ON email_addresses
WHEN NEW.agent_id IS NOT NULL AND NEW.status IN ('pending','active')
 AND EXISTS(SELECT 1 FROM email_addresses
   WHERE account_id=NEW.account_id AND agent_id=NEW.agent_id AND status IN ('pending','active'))
BEGIN SELECT RAISE(ABORT,'agent_mailbox_already_reserved'); END;
CREATE TRIGGER IF NOT EXISTS trg_email_addresses_one_active_agent_update
BEFORE UPDATE OF account_id,agent_id,status ON email_addresses
WHEN NEW.agent_id IS NOT NULL AND NEW.status IN ('pending','active')
 AND EXISTS(SELECT 1 FROM email_addresses
   WHERE account_id=NEW.account_id AND agent_id=NEW.agent_id AND status IN ('pending','active') AND id<>OLD.id)
BEGIN SELECT RAISE(ABORT,'agent_mailbox_already_reserved'); END;
CREATE TRIGGER IF NOT EXISTS trg_email_logs_provider_message_unique_insert
BEFORE INSERT ON email_logs
WHEN NEW.provider IS NOT NULL AND NEW.external_message_id IS NOT NULL AND NEW.external_message_id<>''
 AND EXISTS(SELECT 1 FROM email_logs
   WHERE lower(provider)=lower(NEW.provider) AND external_message_id=NEW.external_message_id)
BEGIN SELECT RAISE(ABORT,'provider_message_id_conflict'); END;
CREATE TRIGGER IF NOT EXISTS trg_email_logs_provider_message_unique_update
BEFORE UPDATE OF provider,external_message_id ON email_logs
WHEN NEW.provider IS NOT NULL AND NEW.external_message_id IS NOT NULL AND NEW.external_message_id<>''
 AND EXISTS(SELECT 1 FROM email_logs
   WHERE lower(provider)=lower(NEW.provider) AND external_message_id=NEW.external_message_id AND id<>OLD.id)
BEGIN SELECT RAISE(ABORT,'provider_message_id_conflict'); END;

-- Direction is explicit. Existing provider registrations are inbound; outbound
-- destinations use the same account-owned registry with direction='outbound'.
ALTER TABLE agentsam_webhooks ADD COLUMN direction TEXT NOT NULL DEFAULT 'inbound'
  CHECK (direction IN ('inbound','outbound'));
UPDATE agentsam_webhooks
SET direction=CASE WHEN json_extract(metadata_json,'$.direction')='outbound'
  THEN 'outbound' ELSE 'inbound' END;

-- Legacy webhook summaries/endpoints are retained. Ownership is backfilled
-- only when tenant_id is already an accounts.id; legacy slugs stay unresolved.
CREATE TABLE IF NOT EXISTS agentsam_webhook_weekly (
  id TEXT PRIMARY KEY DEFAULT ('whr_'||lower(hex(randomblob(8)))),
  tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL DEFAULT '',
  endpoint_id TEXT NOT NULL DEFAULT '__unknown__',provider TEXT NOT NULL,
  event_type TEXT NOT NULL,week_start_unix INTEGER NOT NULL,
  total_received INTEGER NOT NULL DEFAULT 0,total_processed INTEGER NOT NULL DEFAULT 0,
  total_failed INTEGER NOT NULL DEFAULT 0,total_input_tokens INTEGER NOT NULL DEFAULT 0,
  total_output_tokens INTEGER NOT NULL DEFAULT 0,total_cost_usd REAL NOT NULL DEFAULT 0,
  last_processed_unix INTEGER,metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(tenant_id,workspace_id,endpoint_id,provider,event_type,week_start_unix)
);
ALTER TABLE agentsam_webhook_weekly ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL;
UPDATE agentsam_webhook_weekly
SET account_id=(
  SELECT w.account_id FROM agentsam_webhooks w
  WHERE w.id=agentsam_webhook_weekly.endpoint_id LIMIT 1
)
WHERE account_id IS NULL AND EXISTS(
  SELECT 1 FROM agentsam_webhooks w WHERE w.id=agentsam_webhook_weekly.endpoint_id
);
UPDATE agentsam_webhook_weekly
SET account_id=tenant_id
WHERE account_id IS NULL AND EXISTS(SELECT 1 FROM accounts a WHERE a.id=agentsam_webhook_weekly.tenant_id);
CREATE INDEX IF NOT EXISTS idx_agentsam_webhook_weekly_account_week
  ON agentsam_webhook_weekly(account_id,week_start_unix DESC);

CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id TEXT PRIMARY KEY DEFAULT ('whe_'||lower(hex(randomblob(6)))),
  tenant_id TEXT NOT NULL DEFAULT 'tenant_sam_primeaux',
  name TEXT NOT NULL,slug TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,description TEXT,endpoint_path TEXT NOT NULL,
  secret_hash TEXT,signature_header TEXT DEFAULT 'X-Hub-Signature-256',
  signature_algo TEXT DEFAULT 'sha256',is_active INTEGER DEFAULT 1,
  allowed_events TEXT,last_received_at TEXT,total_received INTEGER DEFAULT 0,
  total_processed INTEGER DEFAULT 0,total_failed INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
ALTER TABLE webhook_endpoints ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL;
UPDATE webhook_endpoints SET account_id=tenant_id
WHERE account_id IS NULL AND EXISTS(SELECT 1 FROM accounts a WHERE a.id=webhook_endpoints.tenant_id);
CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_account_active
  ON webhook_endpoints(account_id,is_active,updated_at DESC);

UPDATE agentsam_webhook_events
SET account_id=(
  SELECT w.account_id FROM agentsam_webhooks w
  WHERE w.id=agentsam_webhook_events.webhook_id LIMIT 1
)
WHERE account_id IS NULL AND webhook_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM agentsam_webhooks w WHERE w.id=agentsam_webhook_events.webhook_id);
UPDATE agentsam_webhook_events
SET dedupe_key='legacy-row:'||id
WHERE dedupe_key IS NULL OR trim(dedupe_key)='';

CREATE TABLE agentsam_webhook_deliveries (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  webhook_id TEXT NOT NULL REFERENCES agentsam_webhooks(id) ON DELETE CASCADE,
  event_id TEXT,
  event_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  payload_storage_key TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','processing','delivered','failed','unknown','cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  last_attempt_at_unix INTEGER,
  response_status INTEGER,
  last_error_code TEXT,
  last_error_message TEXT,
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  completed_at_unix INTEGER,
  payload_expires_at_unix INTEGER
);
CREATE UNIQUE INDEX idx_agentsam_webhook_deliveries_account_idempotency
  ON agentsam_webhook_deliveries(account_id,idempotency_key);
CREATE INDEX idx_agentsam_webhook_deliveries_due
  ON agentsam_webhook_deliveries(status,next_attempt_at_unix,created_at_unix);
CREATE INDEX idx_agentsam_webhook_deliveries_webhook
  ON agentsam_webhook_deliveries(account_id,webhook_id,created_at_unix DESC);

CREATE TABLE agentsam_webhook_delivery_attempts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  delivery_id TEXT NOT NULL REFERENCES agentsam_webhook_deliveries(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('succeeded','failed','unknown')),
  request_id TEXT,
  response_status INTEGER,
  response_headers_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(response_headers_json)),
  response_preview TEXT,
  error_code TEXT,
  error_message TEXT,
  started_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  completed_at_unix INTEGER,
  UNIQUE(delivery_id,attempt_number)
);
CREATE INDEX idx_agentsam_webhook_delivery_attempts_account_delivery
  ON agentsam_webhook_delivery_attempts(account_id,delivery_id,attempt_number DESC);

CREATE TABLE IF NOT EXISTS agentsam_communications_migration_audit (
  id TEXT PRIMARY KEY,
  migration_key TEXT NOT NULL,
  source_table TEXT NOT NULL,
  source_count INTEGER NOT NULL DEFAULT 0,
  canonical_count INTEGER NOT NULL DEFAULT 0,
  unresolved_count INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch())
);

INSERT INTO agentsam_communications_migration_audit
  (id,migration_key,source_table,source_count,canonical_count,unresolved_count,metadata_json)
SELECT 'acma_'||lower(hex(randomblob(12))),'1474','domains',
  COUNT(*),(SELECT COUNT(*) FROM email_domain_providers WHERE provider='cloudflare'),
  COALESCE(SUM(CASE WHEN NOT EXISTS(SELECT 1 FROM email_domain_providers p
    WHERE p.domain_id=domains.id AND p.account_id IS NOT NULL) THEN 1 ELSE 0 END),0),
  json_object('ownership_source','account_cloudflare_resources','unresolved_policy','leave_account_id_null')
FROM domains;
INSERT INTO agentsam_communications_migration_audit
  (id,migration_key,source_table,source_count,canonical_count,unresolved_count,metadata_json)
SELECT 'acma_'||lower(hex(randomblob(12))),'1474','resend_emails',
  COUNT(*),(SELECT COUNT(*) FROM email_addresses WHERE json_extract(route_config_json,'$.migration_source')='resend_emails'),
  COALESCE(SUM(CASE WHEN NOT EXISTS(SELECT 1 FROM email_addresses a WHERE a.id=resend_emails.id AND a.account_id IS NOT NULL) THEN 1 ELSE 0 END),0),
  json_object('address_uniqueness','case_insensitive_trigger','unresolved_policy','leave_account_id_null')
FROM resend_emails;
INSERT INTO agentsam_communications_migration_audit
  (id,migration_key,source_table,source_count,canonical_count,unresolved_count,metadata_json)
SELECT 'acma_'||lower(hex(randomblob(12))),'1474','email_logs',
  COUNT(*),COUNT(*),COALESCE(SUM(CASE WHEN account_id IS NULL THEN 1 ELSE 0 END),0),
  json_object('backfill_owner_from','user_id only when accounts.id matches')
FROM email_logs;
INSERT INTO agentsam_communications_migration_audit
  (id,migration_key,source_table,source_count,canonical_count,unresolved_count,metadata_json)
SELECT 'acma_'||lower(hex(randomblob(12))),'1474','email_attachments',
  (SELECT COUNT(*) FROM email_attachments__legacy_1474),(SELECT COUNT(*) FROM email_attachments),
  (SELECT COUNT(*) FROM email_attachments WHERE email_id IS NULL),
  json_object('legacy_backup_table','email_attachments__legacy_1474')
;
INSERT INTO agentsam_communications_migration_audit
  (id,migration_key,source_table,source_count,canonical_count,unresolved_count,metadata_json)
SELECT 'acma_'||lower(hex(randomblob(12))),'1474','email_labels',
  (SELECT COUNT(*) FROM email_labels__legacy_1474),(SELECT COUNT(*) FROM email_labels),
  (SELECT COUNT(*) FROM email_labels WHERE email_id IS NULL),
  json_object('legacy_backup_table','email_labels__legacy_1474')
;
INSERT INTO agentsam_communications_migration_audit
  (id,migration_key,source_table,source_count,canonical_count,unresolved_count,metadata_json)
SELECT 'acma_'||lower(hex(randomblob(12))),'1474','email_threads',
  (SELECT COUNT(*) FROM email_threads__legacy_1474),(SELECT COUNT(*) FROM email_threads),
  (SELECT COUNT(*) FROM email_threads WHERE last_message_id IS NULL),
  json_object('legacy_backup_table','email_threads__legacy_1474')
;
INSERT INTO agentsam_communications_migration_audit
  (id,migration_key,source_table,source_count,canonical_count,unresolved_count,metadata_json)
SELECT 'acma_'||lower(hex(randomblob(12))),'1474','email_events',
  (SELECT COUNT(*) FROM email_events__legacy_1474),(SELECT COUNT(*) FROM email_events),
  (SELECT COUNT(*) FROM email_events WHERE email_id IS NULL),
  json_object('legacy_backup_table','email_events__legacy_1474')
;
INSERT INTO agentsam_communications_migration_audit
  (id,migration_key,source_table,source_count,canonical_count,unresolved_count,metadata_json)
SELECT 'acma_'||lower(hex(randomblob(12))),'1474','agentsam_agent_mailboxes',
  COUNT(*),(SELECT COUNT(*) FROM email_addresses WHERE json_extract(route_config_json,'$.migration_source')='agentsam_agent_mailboxes'),
  COALESCE(SUM(CASE WHEN NOT EXISTS(SELECT 1 FROM email_addresses a WHERE a.id=agentsam_agent_mailboxes.id) THEN 1 ELSE 0 END),0),
  json_object('legacy_table_retained',true)
FROM agentsam_agent_mailboxes;
INSERT INTO agentsam_communications_migration_audit
  (id,migration_key,source_table,source_count,canonical_count,unresolved_count,metadata_json)
SELECT 'acma_'||lower(hex(randomblob(12))),'1474','agentsam_webhook_events',
  COUNT(*),COALESCE(SUM(CASE WHEN account_id IS NOT NULL THEN 1 ELSE 0 END),0),
  COALESCE(SUM(CASE WHEN account_id IS NULL THEN 1 ELSE 0 END),0),
  json_object('unresolved_policy','tenant_id is not an ownership authority')
FROM agentsam_webhook_events;
INSERT INTO agentsam_communications_migration_audit
  (id,migration_key,source_table,source_count,canonical_count,unresolved_count,metadata_json)
SELECT 'acma_'||lower(hex(randomblob(12))),'1474','webhook_endpoints',
  COUNT(*),COALESCE(SUM(CASE WHEN account_id IS NOT NULL THEN 1 ELSE 0 END),0),
  COALESCE(SUM(CASE WHEN account_id IS NULL THEN 1 ELSE 0 END),0),
  json_object('legacy_registry_retained',true,'unresolved_policy','tenant_id is not an ownership authority')
FROM webhook_endpoints;
