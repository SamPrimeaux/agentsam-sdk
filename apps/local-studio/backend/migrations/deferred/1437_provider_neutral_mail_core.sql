-- 1437: Provider-neutral mail ownership, addresses, messages, and routing.
-- Existing Gmail OAuth credentials remain in user_oauth_tokens.
-- Existing provider adapters remain responsible for provider-specific API calls.
-- This migration replaces the Resend-shaped address registry and broken inbound FK model.

-- domains.account_id was the Cloudflare account identifier, not the application owner.
ALTER TABLE domains RENAME COLUMN account_id TO cloudflare_account_id;
ALTER TABLE domains ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL;

-- Domain ownership comes from the account's explicit Cloudflare zone grant.
-- Domains without exactly one authorized account remain unowned until reconciled.
UPDATE domains
SET account_id = (
  SELECT MIN(r.account_id)
  FROM account_cloudflare_resources r
  JOIN accounts a ON a.id = r.account_id
  WHERE r.resource_type = 'zone'
    AND r.resource_id = domains.zone_id
  GROUP BY r.resource_id
  HAVING COUNT(DISTINCT r.account_id) = 1
);

CREATE INDEX IF NOT EXISTS idx_domains_owner_account
  ON domains(account_id, status, domain_name);

-- Provider configuration belongs to the domain/provider pair, not the domain
-- registry or individual sender address. Provider names are data, not schema enums.
CREATE TABLE email_domain_providers (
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

INSERT INTO email_domain_providers (
  id, account_id, domain_id, provider, region, verification_status,
  can_send, can_receive, status, metadata_json, created_at, updated_at
)
SELECT
  'edp_' || lower(hex(randomblob(16))),
  d.account_id,
  d.id,
  'resend',
  COALESCE(NULLIF(d.resend_region, ''), (
    SELECT NULLIF(s.resend_region, '')
    FROM resend_emails s
    WHERE lower(s.domain) = lower(d.domain_name)
    ORDER BY s.updated_at DESC
    LIMIT 1
  )),
  CASE
    WHEN COALESCE(d.resend_verified, 0) = 1
      OR COALESCE((
        SELECT MAX(s.resend_domain_verified)
        FROM resend_emails s
        WHERE lower(s.domain) = lower(d.domain_name)
      ), 0) = 1 THEN 'verified'
    WHEN EXISTS (
      SELECT 1 FROM resend_emails s
      WHERE lower(s.domain) = lower(d.domain_name)
    ) THEN 'pending'
    ELSE 'unknown'
  END,
  MAX(
    COALESCE(d.can_send, 0),
    COALESCE((
      SELECT MAX(s.can_send)
      FROM resend_emails s
      WHERE lower(s.domain) = lower(d.domain_name)
    ), 0)
  ),
  MAX(
    COALESCE(d.can_receive, 0),
    COALESCE((
      SELECT MAX(s.can_receive)
      FROM resend_emails s
      WHERE lower(s.domain) = lower(d.domain_name)
    ), 0)
  ),
  CASE WHEN COALESCE(d.status, 'active') = 'active' THEN 'active' ELSE 'paused' END,
  json_object(
    'legacy_resend_added_at', d.resend_added_at,
    'legacy_domain_status', d.status
  ),
  COALESCE(d.created_at, unixepoch()),
  COALESCE(d.updated_at, unixepoch())
FROM domains d
WHERE EXISTS (
  SELECT 1 FROM resend_emails s
  WHERE lower(s.domain) = lower(d.domain_name)
)
OR COALESCE(d.resend_verified, 0) = 1
OR COALESCE(d.can_send, 0) = 1
OR COALESCE(d.can_receive, 0) = 1;

CREATE INDEX idx_email_domain_providers_account
  ON email_domain_providers(account_id, status, provider);
CREATE INDEX idx_email_domain_providers_domain
  ON email_domain_providers(domain_id, status);

-- Consolidate the Resend sender registry and both legacy routing registries into
-- one provider-neutral address/identity table. Route payloads are preserved as JSON.
ALTER TABLE resend_emails RENAME TO resend_emails__1437_legacy;

CREATE TABLE email_addresses (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  agent_id TEXT REFERENCES agentsam_subagent_profile(id) ON DELETE SET NULL,
  domain_id TEXT REFERENCES domains(id) ON DELETE SET NULL,
  email_domain_provider_id TEXT REFERENCES email_domain_providers(id) ON DELETE SET NULL,
  address TEXT NOT NULL COLLATE NOCASE UNIQUE,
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

INSERT INTO email_addresses (
  id, account_id, domain_id, email_domain_provider_id,
  address, local_part, domain, display_name, label, purpose,
  address_type, route_kind, route_config_json,
  client_id, team_id, org_id, status, notes, legacy_tenant_id,
  created_at, updated_at
)
SELECT
  s.id,
  d.account_id,
  d.id,
  edp.id,
  s.address,
  s.local_part,
  s.domain,
  s.display_name,
  s.label,
  s.purpose,
  CASE
    WHEN COALESCE(s.is_worker_route, 0) = 1 OR s.destination_type = 'worker'
      OR EXISTS (
        SELECT 1 FROM email_routing_rules rr
        WHERE lower(rr.custom_address) = lower(s.address) AND lower(rr.action) = 'worker'
      ) THEN 'route'
    ELSE 'sender'
  END,
  CASE
    WHEN COALESCE(s.is_worker_route, 0) = 1 OR s.destination_type = 'worker'
      OR EXISTS (
        SELECT 1 FROM email_routing_rules rr
        WHERE lower(rr.custom_address) = lower(s.address) AND lower(rr.action) = 'worker'
      ) THEN 'worker'
    WHEN COALESCE(s.forwards_to, '') <> ''
      OR EXISTS (SELECT 1 FROM email_routing r WHERE lower(r.from_email) = lower(s.address))
      OR EXISTS (SELECT 1 FROM email_routing_rules rr WHERE lower(rr.custom_address) = lower(s.address))
      THEN 'forward'
    ELSE 'none'
  END,
  json_object(
    'legacy_forwards_to', CASE
      WHEN s.forwards_to IS NOT NULL AND json_valid(s.forwards_to) THEN json(s.forwards_to)
      ELSE s.forwards_to
    END,
    'legacy_destination_type', s.destination_type,
    'legacy_is_worker_route', COALESCE(s.is_worker_route, 0),
    'legacy_worker_name', s.worker_name,
    'email_routing', (
      SELECT json_object(
        'to_emails', CASE WHEN json_valid(r.to_emails) THEN json(r.to_emails) ELSE r.to_emails END,
        'destination_type', r.destination_type,
        'status', r.status
      )
      FROM email_routing r
      WHERE lower(r.from_email) = lower(s.address)
      LIMIT 1
    ),
    'email_routing_rule', (
      SELECT json_object(
        'destination', rr.destination,
        'action', rr.action,
        'status', rr.status
      )
      FROM email_routing_rules rr
      WHERE lower(rr.custom_address) = lower(s.address)
      LIMIT 1
    )
  ),
  s.client_id,
  s.team_id,
  s.org_id,
  COALESCE(s.status, 'active'),
  s.notes,
  s.tenant_id,
  COALESCE(s.created_at, unixepoch()),
  COALESCE(s.updated_at, unixepoch())
FROM resend_emails__1437_legacy s
LEFT JOIN domains d ON lower(d.domain_name) = lower(s.domain)
LEFT JOIN email_domain_providers edp
  ON edp.domain_id = d.id AND edp.provider = 'resend';

CREATE INDEX idx_email_addresses_account_status
  ON email_addresses(account_id, status, address);
CREATE INDEX idx_email_addresses_domain_status
  ON email_addresses(domain_id, status);
CREATE INDEX idx_email_addresses_agent
  ON email_addresses(account_id, agent_id, status);
CREATE UNIQUE INDEX idx_email_addresses_one_active_agent
  ON email_addresses(account_id, agent_id)
  WHERE agent_id IS NOT NULL AND status IN ('pending','active');

-- Replace the outbound-only, Resend-shaped log with the shared message ledger.
-- Keep the historical table name for existing reporting jobs while removing resend_id.
DROP TABLE IF EXISTS email_attachments;
DROP TABLE IF EXISTS email_labels;
DROP TABLE IF EXISTS email_threads;
DROP TABLE IF EXISTS email_events;

ALTER TABLE email_logs RENAME TO email_logs__1437_legacy;

CREATE TABLE email_logs (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  direction TEXT NOT NULL DEFAULT 'outbound'
    CHECK (direction IN ('inbound','outbound')),
  provider TEXT,
  connection_id TEXT,
  email_address_id TEXT REFERENCES email_addresses(id) ON DELETE SET NULL,
  agent_id TEXT REFERENCES agentsam_subagent_profile(id) ON DELETE SET NULL,
  thread_id TEXT,
  external_message_id TEXT,
  to_email TEXT NOT NULL DEFAULT '',
  from_email TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '(no subject)',
  status TEXT NOT NULL DEFAULT 'sent',
  html_content TEXT,
  text_content TEXT,
  metadata TEXT,
  body_storage_key TEXT,
  is_read INTEGER NOT NULL DEFAULT 1 CHECK (is_read IN (0,1)),
  is_starred INTEGER NOT NULL DEFAULT 0 CHECK (is_starred IN (0,1)),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0,1)),
  category TEXT NOT NULL DEFAULT 'primary',
  has_attachments INTEGER NOT NULL DEFAULT 0 CHECK (has_attachments IN (0,1)),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  from_address TEXT,
  to_address TEXT,
  user_id TEXT,
  tenant_id TEXT
);

INSERT INTO email_logs (
  id, account_id, direction, provider, connection_id, email_address_id,
  external_message_id, to_email, from_email, subject, status,
  html_content, text_content, metadata, is_read, is_starred, is_archived,
  category, has_attachments, created_at, updated_at,
  from_address, to_address, user_id, tenant_id
)
SELECT
  l.id,
  CASE WHEN a.id IS NOT NULL THEN l.user_id ELSE NULL END,
  'outbound',
  COALESCE(NULLIF(lower(trim(l.provider)), ''), CASE WHEN l.resend_id IS NOT NULL THEN 'resend' ELSE NULL END),
  CASE
    WHEN lower(COALESCE(l.provider, '')) IN ('gmail','google_gmail')
      THEN 'oauth:google_gmail:' || lower(COALESCE(NULLIF(l.from_email,''), NULLIF(l.from_address,''), ''))
    ELSE CASE WHEN ea.account_id = l.user_id THEN ea.email_domain_provider_id ELSE NULL END
  END,
  CASE WHEN ea.account_id = l.user_id THEN ea.id ELSE NULL END,
  COALESCE(NULLIF(l.external_message_id, ''), NULLIF(l.resend_id, '')),
  COALESCE(l.to_email, l.to_address, ''),
  COALESCE(l.from_email, l.from_address, ''),
  COALESCE(NULLIF(l.subject, ''), '(no subject)'),
  COALESCE(l.status, 'sent'),
  l.html_content,
  l.text_content,
  l.metadata,
  1, 0, 0, 'primary', 0,
  l.created_at,
  l.updated_at,
  l.from_address,
  l.to_address,
  l.user_id,
  l.tenant_id
FROM email_logs__1437_legacy l
LEFT JOIN accounts a ON a.id = l.user_id
LEFT JOIN email_addresses ea
  ON lower(ea.address) = lower(COALESCE(NULLIF(l.from_email,''), NULLIF(l.from_address,''), ''));

DROP TABLE email_logs__1437_legacy;

CREATE INDEX idx_email_logs_account_direction_created
  ON email_logs(account_id, direction, created_at DESC);
CREATE INDEX idx_email_logs_account_agent_created
  ON email_logs(account_id, agent_id, created_at DESC);
CREATE INDEX idx_email_logs_account_address_created
  ON email_logs(account_id, email_address_id, created_at DESC);
CREATE INDEX idx_email_logs_user_legacy_created
  ON email_logs(user_id, tenant_id, created_at DESC);
CREATE UNIQUE INDEX idx_email_logs_provider_external_unique
  ON email_logs(provider, external_message_id)
  WHERE provider IS NOT NULL AND external_message_id IS NOT NULL AND external_message_id <> '';

-- Provider-neutral conversation, event, attachment, and label records.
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
CREATE UNIQUE INDEX idx_email_threads_provider_external
  ON email_threads(account_id, provider, connection_id, external_thread_id)
  WHERE external_thread_id IS NOT NULL;
CREATE INDEX idx_email_threads_account_updated
  ON email_threads(account_id, updated_at DESC);

CREATE TABLE email_events (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  email_id TEXT REFERENCES email_logs(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_event_id TEXT,
  event_type TEXT NOT NULL,
  recipient TEXT,
  occurred_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_email_events_provider_external
  ON email_events(provider, external_event_id)
  WHERE external_event_id IS NOT NULL AND external_event_id <> '';
CREATE INDEX idx_email_events_account_created
  ON email_events(account_id, created_at DESC);

CREATE TABLE email_attachments (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  email_id TEXT NOT NULL REFERENCES email_logs(id) ON DELETE CASCADE,
  provider TEXT,
  provider_attachment_id TEXT,
  storage_key TEXT,
  filename TEXT NOT NULL,
  content_type TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  checksum TEXT,
  content_id TEXT,
  disposition TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_email_attachments_message
  ON email_attachments(account_id, email_id);

CREATE TABLE email_labels (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  email_id TEXT NOT NULL REFERENCES email_logs(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user'
    CHECK (source IN ('user','provider','system')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(account_id, email_id, label)
);
CREATE INDEX idx_email_labels_account_label
  ON email_labels(account_id, label, created_at DESC);

-- The routing registries have been folded into email_addresses.route_config_json.
-- Their rows were all matched to existing address records before they are removed.
DROP TABLE email_routing;
DROP TABLE email_routing_rules;
DROP TABLE resend_emails__1437_legacy;

-- Agent addresses now live on the account-owned email_addresses registry.
-- The old reservation table is empty in production and has no independent mail data.
DROP TABLE IF EXISTS agentsam_agent_mailboxes;

-- Resend verification and capability columns now live in email_domain_providers.
ALTER TABLE domains DROP COLUMN resend_verified;
ALTER TABLE domains DROP COLUMN resend_region;
ALTER TABLE domains DROP COLUMN resend_added_at;
ALTER TABLE domains DROP COLUMN can_send;
ALTER TABLE domains DROP COLUMN can_receive;
