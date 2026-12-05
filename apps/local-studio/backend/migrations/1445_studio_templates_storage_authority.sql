-- Make studio_templates the complete storage-location authority for template payloads
-- and previews. r2_buckets/r2_storage_routes are used only for this one-time backfill;
-- template runtime reads and writes no longer depend on either registry.

ALTER TABLE studio_templates ADD COLUMN payload_storage_provider TEXT
  CHECK (payload_storage_provider IS NULL OR payload_storage_provider IN ('cloudflare_r2'));
ALTER TABLE studio_templates ADD COLUMN payload_storage_account_id TEXT;
ALTER TABLE studio_templates ADD COLUMN payload_storage_bucket TEXT;
ALTER TABLE studio_templates ADD COLUMN payload_storage_access_mode TEXT
  CHECK (payload_storage_access_mode IS NULL OR payload_storage_access_mode IN ('plugin_oauth','worker_binding'));
ALTER TABLE studio_templates ADD COLUMN payload_storage_binding_name TEXT;
ALTER TABLE studio_templates ADD COLUMN payload_storage_installation_id TEXT
  REFERENCES agentsam_plugin_installations(id) ON DELETE SET NULL;

ALTER TABLE studio_templates ADD COLUMN preview_storage_provider TEXT
  CHECK (preview_storage_provider IS NULL OR preview_storage_provider IN ('cloudflare_r2'));
ALTER TABLE studio_templates ADD COLUMN preview_storage_account_id TEXT;
ALTER TABLE studio_templates ADD COLUMN preview_storage_bucket TEXT;
ALTER TABLE studio_templates ADD COLUMN preview_storage_access_mode TEXT
  CHECK (preview_storage_access_mode IS NULL OR preview_storage_access_mode IN ('plugin_oauth','worker_binding'));
ALTER TABLE studio_templates ADD COLUMN preview_storage_binding_name TEXT;
ALTER TABLE studio_templates ADD COLUMN preview_storage_installation_id TEXT
  REFERENCES agentsam_plugin_installations(id) ON DELETE SET NULL;

-- Account-owned working copies live in this same catalog, while platform rows stay
-- globally readable. Credentials remain in the canonical plugin installation/grant.
ALTER TABLE studio_templates ADD COLUMN owner_account_id TEXT
  REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE studio_templates ADD COLUMN created_by_user_id TEXT
  REFERENCES auth_users(id) ON DELETE SET NULL;
ALTER TABLE studio_templates ADD COLUMN source_template_id TEXT
  REFERENCES studio_templates(id) ON DELETE SET NULL;

UPDATE studio_templates
SET payload_storage_provider = (
      SELECT CASE WHEN b.bucket_name IS NOT NULL THEN 'cloudflare_r2' END
      FROM r2_buckets b WHERE b.id = studio_templates.payload_bucket_id
    ),
    payload_storage_account_id = (
      SELECT b.connection_account_identifier FROM r2_buckets b
      WHERE b.id = studio_templates.payload_bucket_id
    ),
    payload_storage_bucket = (
      SELECT b.bucket_name FROM r2_buckets b WHERE b.id = studio_templates.payload_bucket_id
    ),
    payload_storage_access_mode = (
      SELECT CASE b.access_mode WHEN 'oauth_api' THEN 'plugin_oauth' WHEN 'binding' THEN 'worker_binding' END
      FROM r2_buckets b WHERE b.id = studio_templates.payload_bucket_id
    ),
    payload_storage_binding_name = (
      SELECT b.binding_name FROM r2_buckets b WHERE b.id = studio_templates.payload_bucket_id
    ),
    payload_storage_installation_id = (
      SELECT i.id
      FROM r2_buckets b
      JOIN agentsam_plugin_installations i ON i.account_id = b.connection_user_id
      JOIN agentsam_plugins p ON p.id = i.plugin_id AND p.plugin_key = 'cloudflare' AND p.provider_key = 'cloudflare'
      JOIN agentsam_plugin_oauth_grants g ON g.installation_id = i.id
        AND g.provider_key = 'cloudflare'
        AND g.provider_account_id = b.connection_account_identifier
        AND g.revoked_at IS NULL
      WHERE b.id = studio_templates.payload_bucket_id
        AND b.access_mode = 'oauth_api'
        AND i.enabled = 1 AND i.setup_status = 'connected'
      ORDER BY g.updated_at DESC, i.updated_at DESC
      LIMIT 1
    )
WHERE payload_bucket_id IS NOT NULL;

UPDATE studio_templates
SET preview_storage_provider = (
      SELECT CASE WHEN b.bucket_name IS NOT NULL THEN 'cloudflare_r2' END
      FROM r2_buckets b WHERE b.id = studio_templates.preview_bucket_id
    ),
    preview_storage_account_id = (
      SELECT b.connection_account_identifier FROM r2_buckets b
      WHERE b.id = studio_templates.preview_bucket_id
    ),
    preview_storage_bucket = (
      SELECT b.bucket_name FROM r2_buckets b WHERE b.id = studio_templates.preview_bucket_id
    ),
    preview_storage_access_mode = (
      SELECT CASE b.access_mode WHEN 'oauth_api' THEN 'plugin_oauth' WHEN 'binding' THEN 'worker_binding' END
      FROM r2_buckets b WHERE b.id = studio_templates.preview_bucket_id
    ),
    preview_storage_binding_name = (
      SELECT b.binding_name FROM r2_buckets b WHERE b.id = studio_templates.preview_bucket_id
    ),
    preview_storage_installation_id = (
      SELECT i.id
      FROM r2_buckets b
      JOIN agentsam_plugin_installations i ON i.account_id = b.connection_user_id
      JOIN agentsam_plugins p ON p.id = i.plugin_id AND p.plugin_key = 'cloudflare' AND p.provider_key = 'cloudflare'
      JOIN agentsam_plugin_oauth_grants g ON g.installation_id = i.id
        AND g.provider_key = 'cloudflare'
        AND g.provider_account_id = b.connection_account_identifier
        AND g.revoked_at IS NULL
      WHERE b.id = studio_templates.preview_bucket_id
        AND b.access_mode = 'oauth_api'
        AND i.enabled = 1 AND i.setup_status = 'connected'
      ORDER BY g.updated_at DESC, i.updated_at DESC
      LIMIT 1
    )
WHERE preview_bucket_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_studio_templates_owner_app_status
  ON studio_templates(owner_account_id, app_id, status, sort_order);
