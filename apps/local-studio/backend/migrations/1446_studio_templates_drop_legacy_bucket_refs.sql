-- The new Worker reads physical storage configuration directly from studio_templates.
-- Drop the obsolete foreign keys only after the storage-authority Worker is deployed.
DROP INDEX IF EXISTS idx_studio_templates_kind;
ALTER TABLE studio_templates DROP COLUMN payload_bucket_id;
ALTER TABLE studio_templates DROP COLUMN preview_bucket_id;
CREATE INDEX IF NOT EXISTS idx_studio_templates_kind ON studio_templates(resource_kind, status, category);
